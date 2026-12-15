/**
 * Texto vindo do cliente (nome etc.) que entra numa mensagem de WhatsApp enviada pelo sistema, e URL de login
 * montada para a mensagem. Sem isto o cadastro publico serve de rele de links: o atacante cadastra um nome
 * "evil.com/x" e o numero da empresa manda o link a um telefone alheio com a credencial/marca da empresa.
 */
const net = require("net");
const { normalizarHost } = require("./entradaSegura");

// controle C0/C1, separadores de linha/paragrafo e marcas invisiveis (zero-width, direcao do texto)
const RE_CONTROLE = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "g");
const RE_ESQUEMA = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S*/gi;
// dominio solto ("evil.com", "bit.ly/x", "a.b.com.br/p"): TLD so de letras (>= 2), assim "J.R." nao casa
const RE_DOMINIO = /(?:[a-z0-9À-ɏ-]+\.)+[a-z]{2,}(?:[/:?#]\S*)?/gi;
const TLDS = new Set(["com", "net", "org", "br", "io", "co", "me", "info", "biz", "app", "dev", "xyz", "site", "online", "store", "shop", "club", "top", "link", "ly", "gl", "gd", "tk", "ml", "ga", "cf", "gq", "cc", "tv", "us", "uk", "ru", "cn", "pt", "ar", "cl", "mx", "edu", "gov", "mil", "tech", "live", "page", "click", "ws", "to", "in", "de", "fr", "es", "it", "eu", "ai", "pw", "icu", "vip", "cloud", "fun", "one", "work", "bio", "wiki"]);
// so e' dominio se a parte apos o ultimo ponto (antes de / : ? #) for um TLD conhecido
const ehDominio = (m) => {
  const host = m.split(/[/:?#]/)[0];
  const tld = host.slice(host.lastIndexOf(".") + 1).toLowerCase();
  return TLDS.has(tld);
};

/** Sem URL, sem quebra de linha/controle, ate 60 caracteres; vazio vira `padrao`. */
function limparTextoVar(valor, padrao = "Cliente", max = 60) {
  let t = String(valor ?? "")
    .replace(RE_CONTROLE, " ")
    .replace(RE_ESQUEMA, " ")
    .replace(RE_DOMINIO, (m) => (ehDominio(m) ? " " : m))
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > max) t = t.slice(0, max).trim();
  return t || padrao;
}

/** Host valido para o login_url: IP literal ou nome (letras, numeros, hifen e ponto) sem nada estranho. */
function hostSeguro(host) {
  const h = String(host || "");
  if (!h) return false;
  if (net.isIP(h.replace(/^\[|\]$/g, ""))) return true;
  const h2 = h.replace(/_/g, "-"); // "_" vale em nome de host interno
  return normalizarHost(h2) === h2 && /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?(:\d{1,5})?$/.test(h);
}

/** Monta http://<gateway>/login?username=..&password=.. so com gateway valido; senao "". */
function montarLoginUrl(gateway, username, senha) {
  if (!hostSeguro(gateway)) return "";
  return `http://${gateway}/login?username=${encodeURIComponent(username)}&password=${encodeURIComponent(senha)}`;
}

/** Revalida um login_url ja montado (http/https, sem credenciais embutidas, host seguro); senao "". */
function loginUrlSeguro(url) {
  if (!url) return "";
  try {
    const u = new URL(String(url));
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (u.username || u.password) return "";
    return hostSeguro(u.host) ? String(url) : "";
  } catch {
    return "";
  }
}

module.exports = { limparTextoVar, hostSeguro, montarLoginUrl, loginUrlSeguro };
