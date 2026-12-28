// Efí (antiga Gerencianet) - API Pix. Toda chamada (inclusive o OAuth) exige o certificado da conta (mTLS).
// Doc: https://dev.efipay.com.br/docs/api-pix/credenciais/
const axios = require("axios");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const tls = require("tls");
const db = require("../../db");

const URLS = {
  producao: "https://pix.api.efipay.com.br",
  homologacao: "https://pix-h.api.efipay.com.br",
};

const DIR_CERT = path.join(__dirname, "..", "..", "certificados");
const NOME_CERT = /^efi_emp(\d+)\.(p12|pem)$/;
const TXID = /^[a-zA-Z0-9]{26,35}$/;

class EfiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "EfiError";
    this.status = status || null;
  }
}

function parseJson(v) {
  if (!v) return {};
  try {
    return typeof v === "string" ? JSON.parse(v) : v;
  } catch {
    return {};
  }
}

/** Config Efí da empresa (empresa_configs tipo 'efi'); null se nao houver. Lanca em erro de banco. */
async function carregarConfigEstrito(empresaId) {
  const [rows] = await db.query(
    "SELECT config_json FROM empresa_configs WHERE empresa_id = ? AND config_type = 'efi'",
    [empresaId]
  );
  return rows && rows[0] ? parseJson(rows[0].config_json) : null;
}

/** Igual, mas erro de leitura vira null (so para LER; quem vai regravar usa a versao estrita). */
async function carregarConfig(empresaId) {
  try {
    return await carregarConfigEstrito(empresaId);
  } catch {
    return null;
  }
}

async function gravarConfig(empresaId, cfg) {
  await db.query(
    `INSERT INTO empresa_configs (empresa_id, config_type, config_json)
     VALUES (?, 'efi', ?)
     ON DUPLICATE KEY UPDATE config_json = VALUES(config_json), atualizado_em = CURRENT_TIMESTAMP`,
    [empresaId, JSON.stringify(cfg)]
  );
}

/** Credenciais, chave Pix e certificado presentes? */
function completa(cfg) {
  return !!(cfg && cfg.client_id && cfg.client_secret && cfg.chave_pix && NOME_CERT.test(String(cfg.certificado_nome || "")));
}

/** A empresa cobra o PIX do portal pela Efí? (config completa e opcao ligada) */
function pixAtivo(cfg) {
  return completa(cfg) && String(cfg.ativo) === "1";
}

/** Grava o webhook_token da empresa (gerado uma vez) e o devolve. */
async function obterOuCriarWebhookToken(empresaId) {
  const cfg = (await carregarConfigEstrito(empresaId)) || {};
  if (cfg.webhook_token) return cfg.webhook_token;
  const token = crypto.randomBytes(24).toString("hex");
  await gravarConfig(empresaId, { ...cfg, webhook_token: token });
  return token;
}

/** Empresa dona do webhook_token (rota publica do webhook). */
async function empresaPorWebhookToken(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) return null;
  const [rows] = await db.query(
    "SELECT empresa_id, config_json FROM empresa_configs WHERE config_type = 'efi' AND JSON_UNQUOTE(JSON_EXTRACT(config_json, '$.webhook_token')) = ? LIMIT 1",
    [token]
  );
  if (!rows.length) return null;
  return { empresaId: rows[0].empresa_id, cfg: parseJson(rows[0].config_json) };
}

// ---------- certificado ----------

/** Opcoes de TLS a partir do arquivo: .p12 (senha vazia, padrao da Efí) ou .pem com certificado + chave. */
function opcoesTls(conteudo, ext) {
  return ext === "pem" ? { cert: conteudo, key: conteudo } : { pfx: conteudo, passphrase: "" };
}

/** O arquivo e' um certificado utilizavel? (o Node precisa conseguir abrir certificado + chave) */
function certificadoValido(conteudo, ext) {
  try {
    tls.createSecureContext(opcoesTls(conteudo, ext));
    return true;
  } catch {
    return false;
  }
}

/** Grava o certificado da empresa (0600) e devolve o nome do arquivo. O nome nunca vem do cliente. */
function salvarCertificado(empresaId, conteudo, ext) {
  const id = Number(empresaId);
  if (!Number.isInteger(id) || id <= 0 || !["p12", "pem"].includes(ext)) throw new EfiError("Certificado inválido");
  fs.mkdirSync(DIR_CERT, { recursive: true, mode: 0o700 });
  for (const e of ["p12", "pem"]) {
    try { fs.unlinkSync(path.join(DIR_CERT, `efi_emp${id}.${e}`)); } catch { /* nao existia */ }
  }
  const nome = `efi_emp${id}.${ext}`;
  fs.writeFileSync(path.join(DIR_CERT, nome), conteudo, { mode: 0o600 });
  agentes.clear();
  return nome;
}

const agentes = new Map();

function agenteDe(cfg) {
  const nome = String(cfg?.certificado_nome || "");
  const m = NOME_CERT.exec(nome);
  if (!m) throw new EfiError("Certificado da Efí não enviado");
  const arquivo = path.join(DIR_CERT, nome);
  let mtime;
  try {
    mtime = fs.statSync(arquivo).mtimeMs;
  } catch {
    throw new EfiError("Certificado da Efí não encontrado no servidor. Envie o arquivo de novo.");
  }
  const chave = `${nome}:${mtime}`;
  if (!agentes.has(chave)) {
    agentes.set(chave, new https.Agent({ ...opcoesTls(fs.readFileSync(arquivo), m[2]), keepAlive: true }));
  }
  return agentes.get(chave);
}

// ---------- chamadas ----------

// "sandbox" = valor gravado pela tela antiga; tratado como homologacao.
const homologacao = (cfg) => ["homologacao", "sandbox"].includes(cfg?.ambiente);
const base = (cfg) => (homologacao(cfg) ? URLS.homologacao : URLS.producao);

function mensagemDeErro(err) {
  const d = err.response?.data;
  if (d && typeof d === "object") {
    const viol = Array.isArray(d.violacoes) ? d.violacoes.map((v) => v.razao).filter(Boolean).join("; ") : "";
    const txt = viol || d.mensagem || d.detail || d.error_description || d.title || d.nome;
    if (txt) return String(txt).slice(0, 200);
  }
  if (err.response?.status === 401) return "Client ID ou Client Secret da Efí inválidos";
  // 403 sem corpo JSON = a Efí barrou a conexao antes da API: o certificado nao foi aceito neste ambiente.
  if (err.response?.status === 403) {
    return "A Efí recusou o certificado (403). Confira se o certificado é do mesmo ambiente escolhido (produção ou homologação) e da mesma conta das credenciais, e se a aplicação tem a API Pix ativada.";
  }
  if (/certificate|handshake|EPROTO|ECONNRESET|socket hang up/i.test(String(err.message))) {
    return "A Efí recusou o certificado. Confira se o certificado e as credenciais são do mesmo ambiente (produção ou homologação).";
  }
  return err.message || "Erro na Efí";
}

const tokens = new Map(); // `${ambiente}:${client_id}` -> { token, expira }

async function obterToken(cfg, { forcar = false } = {}) {
  if (!cfg?.client_id || !cfg?.client_secret) throw new EfiError("Credenciais da Efí não configuradas");
  const chave = `${homologacao(cfg) ? "h" : "p"}:${cfg.client_id}`;
  const guardado = tokens.get(chave);
  if (!forcar && guardado && guardado.expira > Date.now()) return guardado.token;
  try {
    const r = await axios({
      method: "post",
      url: `${base(cfg)}/oauth/token`,
      data: { grant_type: "client_credentials" },
      httpsAgent: agenteDe(cfg),
      proxy: false,
      timeout: 15000,
      headers: {
        Authorization: `Basic ${Buffer.from(`${cfg.client_id}:${cfg.client_secret}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
    });
    const segundos = Number(r.data?.expires_in) || 3600;
    tokens.set(chave, { token: r.data.access_token, expira: Date.now() + Math.max(60, segundos - 120) * 1000 });
    return r.data.access_token;
  } catch (err) {
    if (err instanceof EfiError) throw err;
    throw new EfiError(mensagemDeErro(err), err.response?.status);
  }
}

async function chamar(cfg, method, caminho, { data, headers } = {}) {
  for (let tentativa = 0; ; tentativa++) {
    const token = await obterToken(cfg, { forcar: tentativa > 0 });
    try {
      const r = await axios({
        method,
        url: `${base(cfg)}${caminho}`,
        data,
        httpsAgent: agenteDe(cfg),
        proxy: false,
        timeout: 15000,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(headers || {}) },
      });
      return r.data;
    } catch (err) {
      if (err.response?.status === 401 && tentativa === 0) continue; // token expirou antes da hora: pede outro
      throw new EfiError(mensagemDeErro(err), err.response?.status);
    }
  }
}

/** Teste de credencial + certificado: consegue um token novo. */
const testar = (cfg) => obterToken(cfg, { forcar: true });

/** txid proprio (26-35 alfanumericos): amarra a cobranca ao pagamento interno e nao e' adivinhavel. */
function gerarTxid(pagamentoId, empresaId) {
  const prefixo = `pag${pagamentoId}e${empresaId}x`;
  return (prefixo + crypto.randomBytes(20).toString("hex")).slice(0, 32);
}

const referenciaDe = (pagamentoId, empresaId) => `pag_${pagamentoId}_emp_${empresaId}`;

/** Cobranca imediata (valor em reais) + QR Code. `devedor` so vai se houver CPF e nome (a Efí exige os dois). */
async function criarCobrancaPix(cfg, { txid, valor, descricao, referencia, cpf, nome, expiracao = 3600 }) {
  const cpfDigitos = String(cpf || "").replace(/\D/g, "");
  const cob = await chamar(cfg, "put", `/v2/cob/${txid}`, {
    data: {
      calendario: { expiracao },
      ...(cpfDigitos.length === 11 && nome ? { devedor: { cpf: cpfDigitos, nome: String(nome).slice(0, 200) } } : {}),
      valor: { original: Number(valor).toFixed(2) },
      chave: cfg.chave_pix,
      solicitacaoPagador: String(descricao || "Acesso Wi-Fi").slice(0, 140),
      infoAdicionais: [{ nome: "ref", valor: referencia }],
    },
  });
  const locId = cob?.loc?.id;
  if (!locId) throw new EfiError("A Efí não devolveu o QR Code da cobrança");
  const qr = await chamar(cfg, "get", `/v2/loc/${encodeURIComponent(locId)}/qrcode`);
  const imagem = String(qr?.imagemQrcode || "").replace(/^data:image\/[a-z+]+;base64,/i, "");
  const copiaCola = qr?.qrcode || cob.pixCopiaECola;
  if (!imagem || !copiaCola) throw new EfiError("A Efí não devolveu o QR Code da cobrança");
  return { id: cob.txid || txid, qr_code_base64: imagem, copia_cola: copiaCola };
}

const obterCobranca = (cfg, txid) => {
  if (!TXID.test(String(txid || ""))) throw new EfiError("txid inválido");
  return chamar(cfg, "get", `/v2/cob/${txid}`);
};

/**
 * Registra o webhook da chave Pix. `x-skip-mtls-checking` dispensa o mTLS na NOSSA ponta (o nginx nao valida o
 * certificado da Efí): a seguranca vem do token na URL e de reler a cobranca na API antes de aprovar.
 */
const registrarWebhook = (cfg, url) =>
  chamar(cfg, "put", `/v2/webhook/${encodeURIComponent(cfg.chave_pix)}`, {
    data: { webhookUrl: url },
    headers: { "x-skip-mtls-checking": "true" },
  });

// ---------- cartao (API Cobrancas) ----------
// Outra API da Efí: mesmo Client ID/Secret da aplicacao (com a "API de Emissao de cobrancas" ativada), SEM
// certificado. O payment_token e' gerado no navegador do cliente; o servidor nunca recebe o numero do cartao.
// Doc: https://dev.efipay.com.br/docs/api-cobrancas/cartao/

const URLS_COBRANCAS = {
  producao: "https://cobrancas.api.efipay.com.br",
  homologacao: "https://cobrancas-h.api.efipay.com.br",
};
const URL_TOKENIZADOR = "https://tokenizer.sejaefi.com.br";
const PAYEE_CODE = /^[a-zA-Z0-9]{16,64}$/;
const PAYMENT_TOKEN = /^[a-zA-Z0-9]{20,128}$/;
const STATUS_CARTAO_PAGO = ["approved", "paid", "settled"];
const STATUS_CARTAO_RECUSADO = ["unpaid", "canceled", "expired"];
const ESTORNO_CARTAO = { refunded: "refunded", contested: "charged_back" };

const baseCobrancas = (cfg) => (homologacao(cfg) ? URLS_COBRANCAS.homologacao : URLS_COBRANCAS.producao);

/** Credenciais + identificador de conta presentes? (cartao nao usa certificado nem chave Pix) */
function cartaoCompleto(cfg) {
  return !!(cfg && cfg.client_id && cfg.client_secret && PAYEE_CODE.test(String(cfg.payee_code || "")));
}

/** A empresa cobra o CARTAO do portal pela Efí? */
function cartaoAtivo(cfg) {
  return cartaoCompleto(cfg) && String(cfg.cartao) === "1";
}

function mensagemCobrancas(err) {
  const d = err.response?.data;
  if (d && typeof d === "object") {
    const desc = d.error_description;
    const txt = (desc && typeof desc === "object" ? desc.message : desc) || d.message || d.error;
    if (txt) return String(txt).slice(0, 200);
  }
  if (err.response?.status === 401) return "Client ID ou Client Secret da Efí inválidos (ou a API de Emissão de cobranças não está ativada na aplicação)";
  if (err.response?.status === 403) return "A Efí recusou o acesso (403). Confira se a API de Emissão de cobranças está ativada na aplicação e se as credenciais são do ambiente escolhido.";
  return err.message || "Erro na Efí";
}

async function obterTokenCobrancas(cfg, { forcar = false } = {}) {
  if (!cfg?.client_id || !cfg?.client_secret) throw new EfiError("Credenciais da Efí não configuradas");
  const chave = `cob:${homologacao(cfg) ? "h" : "p"}:${cfg.client_id}`;
  const guardado = tokens.get(chave);
  if (!forcar && guardado && guardado.expira > Date.now()) return guardado.token;
  try {
    const r = await axios({
      method: "post",
      url: `${baseCobrancas(cfg)}/v1/authorize`,
      data: { grant_type: "client_credentials" },
      proxy: false,
      timeout: 15000,
      headers: {
        Authorization: `Basic ${Buffer.from(`${cfg.client_id}:${cfg.client_secret}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
    });
    if (!r.data?.access_token) throw new EfiError("A Efí não devolveu o token de acesso");
    const segundos = Number(r.data.expires_in) || 600;
    tokens.set(chave, { token: r.data.access_token, expira: Date.now() + Math.max(30, segundos - 60) * 1000 });
    return r.data.access_token;
  } catch (err) {
    if (err instanceof EfiError) throw err;
    throw new EfiError(mensagemCobrancas(err), err.response?.status);
  }
}

async function chamarCobrancas(cfg, method, caminho, data) {
  for (let tentativa = 0; ; tentativa++) {
    const token = await obterTokenCobrancas(cfg, { forcar: tentativa > 0 });
    try {
      const r = await axios({
        method,
        url: `${baseCobrancas(cfg)}${caminho}`,
        data,
        proxy: false,
        timeout: 30000,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      return r.data;
    } catch (err) {
      if (err.response?.status === 401 && tentativa === 0) continue;
      throw new EfiError(mensagemCobrancas(err), err.response?.status);
    }
  }
}

const testarCartao = (cfg) => obterTokenCobrancas(cfg, { forcar: true });

/**
 * Cobranca de cartao a vista (One Step). `valorCentavos` inteiro. `titular` = dono do CARTAO.
 * Devolve { id, status, motivo } (status da Efí: approved | waiting | unpaid ...).
 */
async function criarCobrancaCartao(cfg, { valorCentavos, descricao, referencia, paymentToken, titular, notificationUrl }) {
  if (!PAYMENT_TOKEN.test(String(paymentToken || ""))) throw new EfiError("Dados do cartão inválidos", 400);
  const tel = String(titular?.telefone || "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  const email = String(titular?.email || "").trim();
  const r = await chamarCobrancas(cfg, "post", "/v1/charge/one-step", {
    items: [{ name: String(descricao || "Acesso Wi-Fi").replace(/[<>]/g, "").slice(0, 255) || "Acesso Wi-Fi", value: Math.round(Number(valorCentavos)), amount: 1 }],
    metadata: { custom_id: referencia, ...(notificationUrl ? { notification_url: notificationUrl } : {}) },
    payment: {
      credit_card: {
        customer: {
          name: String(titular?.nome || "").slice(0, 255),
          cpf: String(titular?.cpf || "").replace(/\D/g, ""),
          ...(email.includes("@") ? { email: email.slice(0, 255) } : {}),
          ...(/^[1-9]{2}9?\d{8}$/.test(tel) ? { phone_number: tel } : {}),
        },
        installments: 1,
        payment_token: paymentToken,
      },
    },
  });
  const d = r?.data || r || {};
  if (!d.charge_id) throw new EfiError("A Efí não devolveu a cobrança do cartão");
  return { id: String(d.charge_id), status: String(d.status || ""), motivo: d.refusal?.reason ? String(d.refusal.reason).slice(0, 200) : null };
}

/** Le a cobranca de cartao na Efí: { charge_id, status, total (centavos), custom_id, reason }. */
async function obterCobrancaCartao(cfg, chargeId) {
  if (!/^\d{1,18}$/.test(String(chargeId || ""))) throw new EfiError("Cobrança inválida");
  const r = await chamarCobrancas(cfg, "get", `/v1/charge/${chargeId}`);
  return r?.data || null;
}

/** Eventos de uma notificacao (a Efí so manda o token; os dados vem desta consulta). */
async function obterNotificacao(cfg, token) {
  if (typeof token !== "string" || !/^[a-zA-Z0-9-]{10,80}$/.test(token)) throw new EfiError("Notificação inválida");
  const r = await chamarCobrancas(cfg, "get", `/v1/notification/${token}`);
  return Array.isArray(r?.data) ? r.data : [];
}

module.exports = {
  EfiError, URLS, TXID, homologacao, carregarConfig, carregarConfigEstrito, gravarConfig, completa, pixAtivo, obterOuCriarWebhookToken, empresaPorWebhookToken,
  certificadoValido, salvarCertificado, testar, gerarTxid, referenciaDe, criarCobrancaPix, obterCobranca, registrarWebhook,
  URLS_COBRANCAS, URL_TOKENIZADOR, PAYEE_CODE, PAYMENT_TOKEN, STATUS_CARTAO_PAGO, STATUS_CARTAO_RECUSADO, ESTORNO_CARTAO,
  cartaoCompleto, cartaoAtivo, testarCartao, criarCobrancaCartao, obterCobrancaCartao, obterNotificacao,
};
