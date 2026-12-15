"use strict";
// Servidores autorizados a baixar atualizacoes (substitui a validacao Hotmart). Lista em plataforma_configs
// (chave 'update_autorizados'); cada servidor tem um e-mail e uma chave de acesso (so o sha256 fica guardado).
const crypto = require("crypto");
const db = require("../../db");

const CHAVE = "update_autorizados";
const MAX = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let fila = Promise.resolve();
function comTrava(fn) {
  const p = fila.then(fn, fn);
  fila = p.catch(() => {});
  return p;
}

const hash = (chave) => crypto.createHash("sha256").update(String(chave)).digest("hex");
const novaChaveTexto = () => crypto.randomBytes(32).toString("hex");
const erro = (status, message) => Object.assign(new Error(message), { status });

async function ler() {
  const [rows] = await db.execute("SELECT config_json FROM plataforma_configs WHERE chave = ?", [CHAVE]);
  if (!rows || !rows[0]) return [];
  try {
    const v = typeof rows[0].config_json === "string" ? JSON.parse(rows[0].config_json) : rows[0].config_json;
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

async function gravar(lista) {
  await db.execute(
    "INSERT INTO plataforma_configs (chave, config_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE config_json = VALUES(config_json)",
    [CHAVE, JSON.stringify(lista)]
  );
}

const publico = ({ chave_hash, ...resto }) => resto;

function validarNome(nome) {
  const n = typeof nome === "string" ? nome.trim() : "";
  if (n.length < 1 || n.length > 80) throw erro(400, "Nome deve ter de 1 a 80 caracteres.");
  return n;
}
function validarEmail(email) {
  const e = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!e || e.length > 150 || !EMAIL_RE.test(e)) throw erro(400, "E-mail inválido.");
  return e;
}

function listar() {
  return comTrava(async () => (await ler()).map(publico));
}

function criar({ nome, email } = {}) {
  return comTrava(async () => {
    const n = validarNome(nome);
    const e = validarEmail(email);
    const lista = await ler();
    if (lista.length >= MAX) throw erro(400, `Limite de ${MAX} servidores autorizados.`);
    if (lista.some((x) => x.email === e)) throw erro(409, "Este e-mail já está autorizado.");
    const chave = novaChaveTexto();
    const item = {
      id: lista.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1,
      nome: n, email: e, chave_hash: hash(chave), ativo: true,
      criado_em: new Date().toISOString(), ultimo_acesso_em: null,
    };
    lista.push(item);
    await gravar(lista);
    return { ...publico(item), chave };
  });
}

function atualizar(id, { nome, ativo } = {}) {
  return comTrava(async () => {
    const lista = await ler();
    const item = lista.find((x) => Number(x.id) === Number(id));
    if (!item) throw erro(404, "Servidor autorizado não encontrado.");
    if (nome !== undefined) item.nome = validarNome(nome);
    if (ativo !== undefined) {
      if (typeof ativo !== "boolean") throw erro(400, "ativo deve ser verdadeiro ou falso.");
      item.ativo = ativo;
    }
    await gravar(lista);
    return publico(item);
  });
}

function novaChave(id) {
  return comTrava(async () => {
    const lista = await ler();
    const item = lista.find((x) => Number(x.id) === Number(id));
    if (!item) throw erro(404, "Servidor autorizado não encontrado.");
    const chave = novaChaveTexto();
    item.chave_hash = hash(chave);
    await gravar(lista);
    return { chave };
  });
}

function remover(id) {
  return comTrava(async () => {
    const lista = await ler();
    const resto = lista.filter((x) => Number(x.id) !== Number(id));
    if (resto.length === lista.length) throw erro(404, "Servidor autorizado não encontrado.");
    await gravar(resto);
    return { ok: true };
  });
}

async function validar(email, chave) {
  try {
    if (typeof email !== "string" || typeof chave !== "string" || !email || !chave) return { valid: false };
    const e = email.trim().toLowerCase();
    return await comTrava(async () => {
      const lista = await ler();
      const item = lista.find((x) => x.email === e);
      if (!item || item.ativo !== true) return { valid: false };
      const a = Buffer.from(hash(chave), "hex");
      const b = Buffer.from(String(item.chave_hash || ""), "hex");
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false };
      try {
        item.ultimo_acesso_em = new Date().toISOString();
        await gravar(lista);
      } catch { /* melhor esforco */ }
      return { valid: true };
    });
  } catch {
    return { valid: false };
  }
}

module.exports = { listar, criar, atualizar, novaChave, remover, validar };
