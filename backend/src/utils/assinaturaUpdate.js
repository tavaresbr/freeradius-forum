"use strict";
// Assinatura dos pacotes de atualizacao (codigo + SQL que o servidor aplica como root). Sem ela, quem
// conseguisse responder no lugar do servidor mestre (URL trocada, DNS, http sem TLS) mandava codigo
// arbitrario. O mestre assina com a chave privada (UPDATE_SIGNING_KEY); os demais conferem com a publica.
const crypto = require("crypto");

/** Resumo canonico do pacote: id + arquivos (caminho, acao, encoding, conteudo) + migrations (ordem, sql). */
function resumoPacote(id, files, migrations) {
  const canonico = JSON.stringify([
    String(id),
    (files || []).map((f) => [String(f.path), String(f.action || ""), String(f.encoding || ""), f.content == null ? "" : String(f.content)]),
    (migrations || []).map((m) => (typeof m === "string" ? [null, m] : [m.ordem == null ? null : Number(m.ordem), m.sql == null ? "" : String(m.sql)])),
  ]);
  return crypto.createHash("sha256").update(canonico).digest();
}

function chavePrivada(env = process.env) {
  const b64 = String(env.UPDATE_SIGNING_KEY || "").trim();
  if (!b64) return null;
  return crypto.createPrivateKey({ key: Buffer.from(b64, "base64"), format: "der", type: "pkcs8" });
}

function chavePublica(env = process.env, padrao = require("../constants/updatePublicKey").UPDATE_PUBLIC_KEY) {
  const b64 = String(env.UPDATE_PUBLIC_KEY || padrao || "").trim();
  if (!b64) return null;
  return crypto.createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
}

function assinarPacote(id, files, migrations, privada) {
  return crypto.sign(null, resumoPacote(id, files, migrations), privada).toString("base64");
}

function verificarPacote(id, files, migrations, assinatura, publica) {
  if (typeof assinatura !== "string" || !assinatura) return false;
  try {
    return crypto.verify(null, resumoPacote(id, files, migrations), publica, Buffer.from(assinatura, "base64"));
  } catch {
    return false;
  }
}

/** Par novo: { privada, publica } em base64 (DER). */
function gerarPar() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    privada: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publica: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

/** O servidor de atualizacao tem que ser https (UPDATE_PERMITIR_HTTP=1 libera http, ex. laboratorio). */
function urlServidorSegura(url, env = process.env) {
  let u;
  try { u = new URL(String(url || "")); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && String(env.UPDATE_PERMITIR_HTTP || "").trim() === "1";
}

module.exports = { resumoPacote, chavePrivada, chavePublica, assinarPacote, verificarPacote, gerarPar, urlServidorSegura };
