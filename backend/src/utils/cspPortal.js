"use strict";
// CSP do HTML de portal customizado (escrito pela empresa) servido em /hotspot/redirect, que fica na MESMA
// origem do painel. Sem `sandbox` o script do portal lia o localStorage (admin_token) de quem abrisse o
// link: uma empresa tomava a sessao de outra, ou do dono da plataforma. Com `sandbox` SEM allow-same-origin
// o documento roda em origem opaca: nao alcanca localStorage/cookies do painel. Continua podendo navegar
// (ex.: location.href = "/lgpd?..."), enviar formularios, abrir links e chamar a API publica por fetch
// (Origin "null", liberado no CORS). O que deixa de funcionar: portal que usa localStorage/sessionStorage/cookie.
// PORTAL_CUSTOM_SANDBOX=0 no .env desliga (so se um portal antigo parar de funcionar; reabre a falha).
const BASE = "default-src 'self' https:; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https:; script-src 'self' 'unsafe-inline' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https:";
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals";

function cspPortalCustom(env = process.env) {
  return String(env.PORTAL_CUSTOM_SANDBOX || "").trim() === "0" ? BASE : `${SANDBOX}; ${BASE}`;
}

module.exports = { cspPortalCustom };
