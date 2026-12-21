// Regras puras da lista "Gerenciar Empresas" (Super Admin): estado, prazo, filtro, ordenação e CSV.
const DIA = 86400000;

export function estadoEmpresa(e) {
  if (e.ativo === 0 || e.ativo === false) return "suspensa";
  const s = e.assinatura_status;
  if (s === "trial") return "teste";
  if (s === "ativa") return "ativa";
  if (s === "vencida" || s === "cancelada") return "vencida";
  return "sem";
}

export function dataFim(e) {
  const v = e.assinatura_status === "trial" ? e.trial_ate || e.vence_em : e.vence_em;
  const d = v ? new Date(v) : null;
  return d && !isNaN(d) ? d : null;
}

export function diasRestantes(e, agora = Date.now()) {
  const d = dataFim(e);
  return d ? Math.ceil((d.getTime() - agora) / DIA) : null;
}

export function textoPrazo(e, agora = Date.now()) {
  const n = diasRestantes(e, agora);
  if (n === null) return "sem vencimento";
  if (e.assinatura_status === "trial") return n >= 0 ? `teste termina em ${n} dia(s)` : `teste acabou há ${-n} dia(s)`;
  return n >= 0 ? `vence em ${n} dia(s)` : `venceu há ${-n} dia(s)`;
}

const so = (v) => String(v || "").toLowerCase();
const digitos = (v) => String(v || "").replace(/\D/g, "");

export function filtrarEmpresas(lista, f, agora = Date.now()) {
  const q = so(f.busca).trim();
  const qd = digitos(f.busca);
  return lista.filter((e) => {
    if (q) {
      const achou = [e.nome, e.email, e.slug, e.razao_social, e.nome_fantasia].some((c) => so(c).includes(q))
        || (qd.length >= 3 && [e.cnpj, e.cpf].some((c) => digitos(c).includes(qd)));
      if (!achou) return false;
    }
    if (f.estado && f.estado !== "todas" && estadoEmpresa(e) !== f.estado) return false;
    if (f.plano && f.plano !== "todos" && (e.assinatura_plano_nome || "—") !== f.plano) return false;
    if (f.tipo && f.tipo !== "todos" && (e.tipo_pessoa || "PJ") !== f.tipo) return false;
    if (f.semEquip && (e.total_mikrotiks || 0) > 0) return false;
    if (f.semAdmin && (e.total_admins || 0) > 0) return false;
    if (f.vence7) {
      const n = diasRestantes(e, agora);
      if (n === null || n < 0 || n > 7) return false;
    }
    return true;
  });
}

const ORDENS = {
  recentes: (a, b) => new Date(b.criado_em || 0) - new Date(a.criado_em || 0),
  antigas: (a, b) => new Date(a.criado_em || 0) - new Date(b.criado_em || 0),
  nome: (a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR"),
  vencimento: (a, b) => (dataFim(a)?.getTime() ?? Infinity) - (dataFim(b)?.getTime() ?? Infinity),
  equipamentos: (a, b) => (b.total_mikrotiks || 0) - (a.total_mikrotiks || 0),
};
export const ORDENS_LISTA = [["recentes", "Mais recentes"], ["antigas", "Mais antigas"], ["nome", "Nome (A-Z)"], ["vencimento", "Vencimento"], ["equipamentos", "Mais equipamentos"]];
export const ordenarEmpresas = (lista, chave) => [...lista].sort(ORDENS[chave] || ORDENS.recentes);

export function contarEstados(lista) {
  const c = { todas: lista.length, ativa: 0, teste: 0, vencida: 0, suspensa: 0 };
  lista.forEach((e) => { const s = estadoEmpresa(e); if (c[s] !== undefined) c[s] += 1; });
  return c;
}

const celula = (v) => {
  let t = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
};
export function empresasParaCsv(lista) {
  const cab = ["Empresa", "E-mail", "Slug", "Tipo", "Documento", "Plano", "Status", "Vencimento", "Equipamentos", "Admins", "Criada em"];
  const linhas = lista.map((e) => [e.nome, e.email, e.slug, e.tipo_pessoa || "PJ", e.cnpj || e.cpf || "", e.assinatura_plano_nome || "", estadoEmpresa(e),
    dataFim(e) ? dataFim(e).toLocaleDateString("pt-BR") : "", e.total_mikrotiks || 0, e.total_admins || 0, e.criado_em ? new Date(e.criado_em).toLocaleDateString("pt-BR") : ""]);
  return "\ufeff" + [cab, ...linhas].map((l) => l.map(celula).join(";")).join("\r\n");
}
