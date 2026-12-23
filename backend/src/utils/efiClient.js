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

module.exports = {
  EfiError, URLS, TXID, homologacao, carregarConfig, carregarConfigEstrito, gravarConfig, completa, pixAtivo, obterOuCriarWebhookToken, empresaPorWebhookToken,
  certificadoValido, salvarCertificado, testar, gerarTxid, referenciaDe, criarCobrancaPix, obterCobranca, registrarWebhook,
};
