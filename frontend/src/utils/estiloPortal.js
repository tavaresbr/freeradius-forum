// Estilo opcional do portal (raio da borda e fonte) vindo de portais.configuracoes.
// Sem valor = visual padrao, nada muda. So pilhas de fonte do SISTEMA (o walled garden
// do hotspot nao libera dominios de fontes). A lista espelha backend/src/utils/portalConfigVisual.js.
export const FONTES = {
  padrao: { label: "Padrão do sistema", stack: null },
  sans: { label: "Sem serifa (limpa)", stack: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif' },
  serif: { label: "Com serifa (clássica)", stack: 'Georgia, "Times New Roman", Times, serif' },
  arredondada: { label: "Arredondada", stack: 'ui-rounded, "Hiragino Maru Gothic ProN", "Quicksand", "Nunito", "Segoe UI", system-ui, sans-serif' },
  humanista: { label: "Humanista", stack: '"Trebuchet MS", "Gill Sans", Candara, Calibri, sans-serif' },
  mono: { label: "Monoespaçada", stack: 'ui-monospace, "SF Mono", Menlo, Consolas, "Courier New", monospace' },
};
export const RAIO_MIN = 0;
export const RAIO_MAX = 32;

export function raioDe(cfg) {
  const r = cfg && cfg.raio_borda;
  return Number.isInteger(r) && r >= RAIO_MIN && r <= RAIO_MAX ? r : null;
}
export function fonteDe(cfg) {
  const f = cfg && cfg.fonte;
  return typeof f === "string" && Object.prototype.hasOwnProperty.call(FONTES, f) && FONTES[f].stack ? f : null;
}
// Atributo que liga as regras de borda do index.css (so quando ha raio definido).
export function atributosPortal(cfg) {
  return raioDe(cfg) !== null ? { "data-portal-raio": "1" } : {};
}
// Mescla o fundo da pagina com a variavel de raio e a fonte.
export function estiloPortal(cfg, base) {
  const out = { ...(base || {}) };
  const r = raioDe(cfg);
  if (r !== null) out["--portal-raio"] = `${r}px`;
  const f = fonteDe(cfg);
  if (f) out.fontFamily = FONTES[f].stack;
  return Object.keys(out).length ? out : undefined;
}
