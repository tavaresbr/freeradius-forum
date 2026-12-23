const db = require("../../db");
const path = require("path");
const multer = require("multer");
const efi = require("../utils/efiClient");
const { baseUrlPublica } = require("../utils/baseUrl");
const { confirmarPagamentoEfi } = require("../services/efiPagamento");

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
    if (!efi.completa(cfg)) {
      return res.status(400).json({ message: "Preencha Client ID, Client Secret e chave Pix, salve e envie o certificado antes de testar." });
    }
    await efi.testar(cfg);
    res.json({ success: true, ambiente: efi.homologacao(cfg) ? "homologacao" : "producao" });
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
