"use strict";
// O FreeRADIUS so conhece o username (radcheck/radreply/radacct nao tem empresa_id). Sem separar
// por empresa, o mesmo CPF/telefone/MAC/codigo de voucher em DUAS empresas vira o MESMO acesso:
// uma sobrescreve a senha e a franquia da outra. Aqui o username real passa a ser
// `e<empresaId>_<base>` (base = CPF, telefone, e-mail, MAC, voucher_<codigo>...).
//
// Compatibilidade (sem migrar dados): um username ANTIGO, sem prefixo, continua valendo para a
// empresa que e' dona dele em `radius_users` (a coluna username e' UNIQUE: so uma empresa e' dona).
// Qualquer outra empresa, e todo acesso novo, usa o nome com prefixo. A query do sqlcounter nao
// muda: ela ja e' por username.
// require na hora do uso: o modulo fica em cache e os testes trocam o db entre um caso e outro
const banco = () => require("../../db");

const RE_PREFIXO = /^e(\d+)_(.+)$/;

function idValido(empresaId) {
  const n = Number(empresaId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Defesa em profundidade: uma BASE vinda do cliente (CPF, telefone, e-mail, MAC) nunca pode ter o
 * formato reservado `e<n>_...` (e' o prefixo de empresa; aceitar a base "ja prefixada" deixaria o
 * cliente apontar para o acesso de OUTRA empresa). Handlers publicos validam com esta funcao e
 * respondem 400; `resolverUsername` tambem recusa (lanca BASE_RESERVADA) como rede de seguranca.
 * NAO vale para username ja resolvido (vouchers.username, login por usuario/senha com o nome real
 * colado: la a senha e' exigida e o caminho e' `acharAcessoPorLogin`/`comPrefixo`, nao esta funcao).
 */
function baseDoClienteValida(base) {
  return !RE_PREFIXO.test(String(base == null ? "" : base).trim());
}

/** `e<empresa>_<base>`; sem empresa valida devolve a base (compatibilidade). */
function comPrefixo(empresaId, base) {
  const id = idValido(empresaId);
  const b = String(base == null ? "" : base);
  if (!id || !b) return b;
  return `e${id}_${b}`;
}

/** true se o username ja tem o prefixo de ALGUMA empresa. */
function temPrefixo(username) {
  return RE_PREFIXO.test(String(username == null ? "" : username));
}

/**
 * Parte "visivel" do username (o que o cliente digita / CPF / MAC). So tira o prefixo da
 * PROPRIA empresa; sem empresa informada tira qualquer prefixo `e<n>_`.
 */
function baseDe(username, empresaId) {
  const u = String(username == null ? "" : username);
  const m = RE_PREFIXO.exec(u);
  if (!m) return u;
  const id = idValido(empresaId);
  if (empresaId != null && (!id || Number(m[1]) !== id)) return u;
  return m[2];
}

/** A empresa e' dona do username ANTIGO (sem prefixo) em radius_users? */
async function donaDoLegado(empresaId, base) {
  const [[row]] = await banco().execute("SELECT empresa_id FROM radius_users WHERE username = ? LIMIT 1", [base]);
  return !!row && row.empresa_id != null && Number(row.empresa_id) === Number(empresaId);
}

/**
 * Username REAL (o que vai no radcheck e que o roteador envia) da base nesta empresa.
 * Antigo sem prefixo se a empresa ja e' dona dele; senao `e<empresa>_<base>`.
 * Erro de banco propaga (cair num nome errado misturaria acessos).
 * @returns {Promise<string>}
 */
async function resolverUsername(empresaId, base) {
  const id = idValido(empresaId);
  const b = String(base == null ? "" : base);
  if (!id || !b) return b;
  if (!baseDoClienteValida(b)) {
    const err = new Error("Base de username no formato reservado");
    err.code = "BASE_RESERVADA";
    throw err;
  }
  if (await donaDoLegado(id, b)) return b;
  return comPrefixo(id, b);
}

/** Os dois nomes possiveis da base nesta empresa (novo primeiro), para consultas com IN (...). */
function nomesPossiveis(empresaId, base) {
  const b = String(base == null ? "" : base);
  if (!b) return [];
  const novo = comPrefixo(empresaId, b);
  return novo === b ? [b] : [novo, b];
}

/**
 * Login por usuario digitado: acha o acesso DESTA empresa. Tenta o nome com prefixo e depois o
 * antigo; o antigo so vale se pertence a esta empresa (ou nao tem dono registrado, como antes).
 * @param {number} empresaId
 * @param {string[]} digitados  ex.: [texto digitado, so digitos do CPF]
 * @returns {Promise<{username: string, senha: string}|null>}
 */
async function acharAcessoPorLogin(empresaId, digitados) {
  const id = idValido(empresaId);
  const vistos = new Set();
  const tentar = async (username, exigirDono) => {
    if (!username || vistos.has(username)) return null;
    vistos.add(username);
    const [[row]] = await banco().execute(
      "SELECT value FROM radcheck WHERE username = ? AND attribute = 'Cleartext-Password'",
      [username]
    );
    if (!row) return null;
    if (exigirDono && id) {
      const [[dono]] = await banco().execute("SELECT empresa_id FROM radius_users WHERE username = ? LIMIT 1", [username]);
      if (dono && Number(dono.empresa_id) !== id) return null;
    }
    return { username, senha: row.value };
  };
  const lista = (digitados || []).map((d) => String(d == null ? "" : d)).filter(Boolean);
  if (id) {
    for (const d of lista) {
      const r = await tentar(comPrefixo(id, d), false);
      if (r) return r;
    }
  }
  for (const d of lista) {
    const r = await tentar(d, true);
    if (r) return r;
  }
  return null;
}

module.exports = { baseDoClienteValida, comPrefixo, temPrefixo, baseDe, resolverUsername, nomesPossiveis, acharAcessoPorLogin, donaDoLegado, RE_PREFIXO };
