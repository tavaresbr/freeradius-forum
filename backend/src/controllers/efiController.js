const db = require("../../db");
const path = require("path");
const multer = require("multer");
const efi = require("../utils/efiClient");
const { baseUrlPublica } = require("../utils/baseUrl");
const axios = require("axios");
const { confirmarPagamentoEfi, estornarCartaoEfi } = require("../services/efiPagamento");

const urlDoWebhook = (req, token) => `${baseUrlPublica(req)}/api/pagamentos/efi/webhook/${token}`;

// POST /api/pagamentos/efi/webhook/:token  e  .../:token/pix  (publico)
// A Efí chama a URL cadastrada (teste, no registro) e a URL + "/pix" (Pix recebido). O token (48 hex, por
// empresa) identifica a empresa; o corpo NAO e' confiavel: cada cobranca e' relida na Efí antes de aprovar.
// Responde 200 mesmo quando ignora, para a Efí nao ficar reenviando por erro nosso.
exports.webhook = async (req, res) => {
  try {
    const dono = await efi.empresaPorWebhookToken(req.params.token);
    if (!dono) return res.sendStatus(404);

    const lista = Array.isArray(req.body?.pix) ? req.body.pix.slice(0, 50) : [];
    const txids = [...new Set(lista.map((p) => p?.txid).filter((t) => typeof t === "string" && efi.TXID.test(t)))];
    for (const txid of txids) {
      const [[pag]] = await db.query(
        "SELECT id FROM pagamentos WHERE mp_pagamento_id = ? AND empresa_id = ? AND gateway = 'efi'",
        [txid, dono.empresaId]
      );
      if (!pag) {
        console.log(`[webhook Efi] cobranca desconhecida (empresa=${dono.empresaId}), ignorando`);
        continue;
      }
      const r = await confirmarPagamentoEfi(pag.id);
      console.log(`[webhook Efi] pag=${pag.id} empresa=${dono.empresaId} => ${r}`);
    }
    res.sendStatus(200);
  } catch (err) {
    console.error("[webhook Efi] erro:", err.message);
    res.sendStatus(500); // a Efí tenta de novo
  }
};

// POST /api/pagamentos/efi/notificacao/:token  (publico; cartao, API Cobrancas)
// A Efí manda so um token de notificacao (campo `notification`); os eventos vem de GET /v1/notification/:token.
// Nada do corpo e' confiavel: a notificacao so aponta QUAL cobranca reler; aprovar/estornar relê a cobranca.
exports.notificacaoCartao = async (req, res) => {
  try {
    const dono = await efi.empresaPorWebhookToken(req.params.token);
    if (!dono) return res.sendStatus(404);
    const aviso = req.body?.notification;
    if (typeof aviso !== "string" || !/^[a-zA-Z0-9-]{10,80}$/.test(aviso) || !efi.cartaoCompleto(dono.cfg)) return res.sendStatus(200);

    const eventos = await efi.obterNotificacao(dono.cfg, aviso);
    const ids = [...new Set(eventos.slice(-50).map((e) => String(e?.identifiers?.charge_id || "")).filter((c) => /^\d{1,18}$/.test(c)))];
    for (const chargeId of ids) {
      const [[pag]] = await db.query(
        "SELECT id, status FROM pagamentos WHERE mp_pagamento_id = ? AND empresa_id = ? AND gateway = 'efi' AND metodo_pagamento = 'cartao'",
        [chargeId, dono.empresaId]
      );
      if (!pag) continue;
      const r = pag.status === "approved" ? await estornarCartaoEfi(pag.id) : await confirmarPagamentoEfi(pag.id);
      console.log(`[notificacao Efi] pag=${pag.id} empresa=${dono.empresaId} => ${r}`);
    }
    res.sendStatus(200);
  } catch (err) {
    console.error("[notificacao Efi] erro:", err.message);
    res.sendStatus(500); // a Efí tenta de novo
  }
};

// GET|POST /api/pagamentos/efi-lib/:alvo/*  (publico)
// Ponte para a biblioteca da Efí que roda no navegador do cliente (frontend/src/vendor/payment-token-efi.js):
// o walled garden do hotspot so libera o nosso dominio, entao as chamadas dela a Efí passam por aqui.
// O cartao ja sai do navegador CRIPTOGRAFADO com a chave publica da Efí: este servidor so repassa o texto
// cifrado (nao consegue ler, nao grava e nao loga). So os caminhos que a biblioteca usa sao aceitos.
const ALVOS_LIB = {
  cob: { base: efi.URLS_COBRANCAS.producao, rotas: [["GET", /^v1\/pubkey$/], ["GET", /^v1\/installments\/[a-zA-Z0-9]{16,64}\/jsonp$/]] },
  cobh: {
    base: efi.URLS_COBRANCAS.homologacao,
    rotas: [["GET", /^v1\/pubkey$/], ["GET", /^v1\/installments\/[a-zA-Z0-9]{16,64}\/jsonp$/], ["GET", /^v1\/card\/[a-zA-Z0-9]{16,64}\/jsonp$/]],
  },
  tok: { base: efi.URL_TOKENIZADOR, rotas: [["GET", /^salt$/], ["POST", /^card$/]] },
};
const PARAMS_LIB = ["code", "brand", "total", "data"];

exports.proxyLib = async (req, res) => {
  const alvo = Object.prototype.hasOwnProperty.call(ALVOS_LIB, req.params.alvo) ? ALVOS_LIB[req.params.alvo] : null;
  const bruto = req.params.caminho;
  const caminho = Array.isArray(bruto) ? bruto.join("/") : String(bruto || "");
  if (!alvo || !alvo.rotas.some(([m, re]) => m === req.method && re.test(caminho))) return res.sendStatus(404);
  try {
    const params = {};
    for (const k of PARAMS_LIB) {
      const v = req.query[k];
      if (typeof v === "string" && v.length <= 8192) params[k] = v;
    }
    const headers = { "Content-Type": req.method === "POST" ? "application/json; charset=UTF-8" : "application/x-www-form-urlencoded; charset=UTF-8" };
    const conta = req.get("Account-code");
    if (conta && efi.PAYEE_CODE.test(conta)) headers["Account-code"] = conta;
    const sessao = req.get("Session-token");
    if (sessao && /^[a-zA-Z0-9-]{8,80}$/.test(sessao)) headers["Session-token"] = sessao;
    let data;
    if (req.method === "POST") {
      const cifrado = req.body?.data;
      if (typeof cifrado !== "string" || cifrado.length > 8192) return res.sendStatus(400);
      data = { data: cifrado };
    }
    const r = await axios({
      method: req.method, url: `${alvo.base}/${caminho}`, params, data, headers,
      proxy: false, timeout: 15000, maxRedirects: 0, maxContentLength: 256 * 1024,
      responseType: "text", transformResponse: [(d) => d], validateStatus: () => true,
    });
    res.status(r.status >= 200 && r.status < 600 ? r.status : 502)
      .set("Cache-Control", "no-store").type("application/json").send(typeof r.data === "string" ? r.data : "");
  } catch (err) {
    console.error("[efi-lib] falha na ponte:", err.code || err.message);
    res.status(502).json({ code: 502, error: "request_error", error_description: "Falha de conexão." });
  }
};

// POST /api/empresa-config/efi/certificado  (multipart, campo "certificado": .p12 ou .pem)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if ([".p12", ".pem"].includes(ext)) cb(null, true);
    else cb(new Error("Envie o certificado no formato .p12 ou .pem"));
  },
}).single("certificado");

exports.enviarCertificado = (req, res) => {
  upload(req, res, async (erroUpload) => {
    if (erroUpload) {
      const grande = erroUpload.code === "LIMIT_FILE_SIZE";
      return res.status(grande ? 413 : 400).json({ message: grande ? "Arquivo grande demais para um certificado." : erroUpload.message });
    }
    try {
      if (!req.file?.buffer?.length) return res.status(400).json({ message: "Selecione o arquivo do certificado." });
      const ext = path.extname(req.file.originalname || "").toLowerCase().slice(1);
      if (!efi.certificadoValido(req.file.buffer, ext)) {
        return res.status(400).json({
          message: "Não consegui abrir este certificado. Envie o .p12 baixado da Efí (sem senha) ou um .pem com certificado e chave.",
        });
      }
      const nome = efi.salvarCertificado(req.empresa_id, req.file.buffer, ext);
      const cfg = (await efi.carregarConfigEstrito(req.empresa_id)) || {};
      await efi.gravarConfig(req.empresa_id, { ...cfg, certificado_nome: nome });
      res.json({ success: true, message: "Certificado salvo." });
    } catch (err) {
      console.error("Erro ao salvar certificado da Efí:", err.message);
      res.status(500).json({ message: "Erro ao salvar o certificado." });
    }
  });
};

// POST /api/empresa-config/efi/testar
exports.testar = async (req, res) => {
  try {
    const cfg = await efi.carregarConfig(req.empresa_id);
    const pix = efi.completa(cfg);
    const cartao = efi.cartaoCompleto(cfg);
    if (!pix && !cartao) {
      return res.status(400).json({
        message: "Preencha e salve antes de testar. PIX: Client ID, Client Secret, chave Pix e certificado. Cartão: Client ID, Client Secret e identificador de conta.",
      });
    }
    // PIX (API Pix, com certificado) e cartao (API Cobrancas, sem certificado) sao testados separadamente.
    const resultado = { success: true, ambiente: efi.homologacao(cfg) ? "homologacao" : "producao", pix: null, cartao: null };
    const tentar = async (fn) => {
      try { await fn(cfg); return { ok: true }; } catch (e) { return { ok: false, message: e.name === "EfiError" ? e.message : "Falha na comunicação com a Efí" }; }
    };
    if (pix) resultado.pix = await tentar(efi.testar);
    if (cartao) resultado.cartao = await tentar(efi.testarCartao);
    const falhas = [resultado.pix, resultado.cartao].filter((r) => r && !r.ok);
    if (falhas.length && falhas.length === [resultado.pix, resultado.cartao].filter(Boolean).length) {
      return res.status(400).json({ ...resultado, success: false, message: falhas[0].message });
    }
    res.json(resultado);
  } catch (err) {
    res.status(400).json({ message: err.name === "EfiError" ? err.message : "Falha na comunicação com a Efí" });
  }
};

// GET /api/empresa-config/efi/webhook  -> URL que a Efí deve chamar
exports.urlWebhook = async (req, res) => {
  try {
    const token = await efi.obterOuCriarWebhookToken(req.empresa_id);
    res.json({ url: urlDoWebhook(req, token) });
  } catch (err) {
    console.error("Erro ao obter URL do webhook Efi:", err.message);
    res.status(500).json({ message: "Erro ao obter a URL do webhook" });
  }
};

// POST /api/empresa-config/efi/webhook/ativar  -> registra o webhook da chave Pix na conta Efí da empresa
exports.ativarWebhook = async (req, res) => {
  try {
    const cfg = await efi.carregarConfig(req.empresa_id);
    if (!efi.completa(cfg)) {
      return res.status(400).json({ message: "Salve as credenciais, a chave Pix e o certificado antes de registrar o webhook." });
    }
    const url = urlDoWebhook(req, await efi.obterOuCriarWebhookToken(req.empresa_id));
    await efi.registrarWebhook(cfg, url);
    res.json({ success: true, url });
  } catch (err) {
    res.status(400).json({ message: err.name === "EfiError" ? err.message : "Não foi possível registrar o webhook na Efí" });
  }
};
