// Destinos de navegacao vindos de configuracao/servidor/query: so http(s) ou caminho relativo
// do proprio site. Bloqueia javascript:, data: e "//host" (open redirect / XSS por location.href).
export function urlSegura(url, fallback = null) {
  if (typeof url !== "string") return fallback;
  const u = url.trim();
  if (/^\/(?![\/\\])/.test(u)) return u;
  try {
    const p = new URL(u);
    return p.protocol === "http:" || p.protocol === "https:" ? p.toString() : fallback;
  } catch {
    return fallback;
  }
}

// Link de botao de campanha: http(s), tel: e mailto: (os dois ultimos so existem gerados pelo servidor).
// Qualquer outro esquema (javascript:, data:...) devolve null = botao sem link.
export function linkBotaoSeguro(url) {
  if (typeof url !== "string") return null;
  const u = url.trim();
  if (/^(tel|mailto):[^\s]+$/i.test(u)) return u;
  if (/^https?:\/\//i.test(u)) return urlSegura(u, null);
  return null;
}
