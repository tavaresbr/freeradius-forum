// Promocoes por WhatsApp: filtros de destinatarios, montagem da mensagem e validacao.
// Funcoes puras (exceto selecionarDestinatarios, que recebe o db) para ficarem testaveis.
const { renderTemplate, normalizarTelefone } = require("../services/whatsappNotify");
const naoPerturbe = require("./naoPerturbe");
const { limparTextoVar } = require("./textoMensagemSegura");

const MAX_NOME = 150;
const MAX_MENSAGEM = 1000;
const MAX_DESTINATARIOS = 5000;
const STATUS_LEAD = ["novo", "contactado", "convertido", "descartado"];
const RODAPE = "\n\nPara não receber mais mensagens, responda SAIR.";

// Aceita so o que a tela envia; qualquer outra chave e' descartada.
function sanitizarFiltros(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  const lista = (v, max) => (Array.isArray(v) ? v : [])
    .map((x) => String(x).trim().slice(0, max)).filter(Boolean).slice(0, 20);
  const out = {
    origens: lista(f.origens, 30),
    status: lista(f.status, 20).filter((s) => STATUS_LEAD.includes(s)),
    q: f.q ? String(f.q).trim().slice(0, 100) : "",
  };
  const dias = Number(f.inativo_dias);
  if (Number.isInteger(dias) && dias >= 1 && dias <= 3650) out.inativo_dias = dias;
  if (f.lgpd_aceite === true || f.lgpd_aceite === 1 || f.lgpd_aceite === "1") out.lgpd_aceite = 1;
  else if (f.lgpd_aceite === false || f.lgpd_aceite === 0 || f.lgpd_aceite === "0") out.lgpd_aceite = 0;
  return out;
}

// WHERE dos leads elegiveis. SEMPRE: empresa, com telefone, sem opt-out e fora de "descartado".
function montarFiltroLeads(filtrosBrutos, empresaId) {
  const f = sanitizarFiltros(filtrosBrutos);
  const where = ["empresa_id = ?", "telefone IS NOT NULL", "telefone <> ''", "whatsapp_optout = 0", "status <> 'descartado'"];
  const params = [empresaId];
  if (f.origens.length) { where.push(`origem IN (${f.origens.map(() => "?").join(",")})`); params.push(...f.origens); }
  if (f.status.length) { where.push(`status IN (${f.status.map(() => "?").join(",")})`); params.push(...f.status); }
  if (f.lgpd_aceite !== undefined) { where.push("lgpd_aceite = ?"); params.push(f.lgpd_aceite); }
  if (f.inativo_dias) {
    // Reativacao: cadastrado ha mais de N dias, com MAC, e sem NENHUMA sessao desse aparelho nos ultimos N dias.
    // (Sem MAC nao da para saber se conectou: nao entra.) MAC comparado sem separadores e em maiusculas.
    where.push("mac IS NOT NULL", "mac <> ''", "criado_em < DATE_SUB(NOW(), INTERVAL ? DAY)");
    where.push(`NOT EXISTS (SELECT 1 FROM radacct ra WHERE ra.acctstarttime >= DATE_SUB(NOW(), INTERVAL ? DAY)
      AND REPLACE(REPLACE(UPPER(ra.callingstationid), '-', ''), ':', '') COLLATE utf8mb4_unicode_ci
        = REPLACE(REPLACE(UPPER(leads.mac), '-', ''), ':', '') COLLATE utf8mb4_unicode_ci)`);
    params.push(f.inativo_dias, f.inativo_dias);
  }
  if (f.q) {
    where.push("(nome LIKE ? OR email LIKE ? OR telefone LIKE ?)");
    const s = `%${f.q}%`;
    params.push(s, s, s);
  }
  return { where: where.join(" AND "), params, filtros: f };
}

function primeiroNome(nome) {
  const n = String(nome || "").trim().split(/\s+/)[0];
  return n ? n.slice(0, 40) : "";
}

// Mensagem final: modelo com {{nome}} + rodape de descadastro (sempre).
function montarMensagem(modelo, nome) {
  return renderTemplate(String(modelo || "").trim(), { nome: limparTextoVar(primeiroNome(nome), "cliente") }) + RODAPE;
}

function validarEnvio(body) {
  const nome = String(body?.nome || "").trim();
  const mensagem = String(body?.mensagem || "").trim();
  if (!nome) return { ok: false, erro: "Informe o nome da promoção" };
  if (nome.length > MAX_NOME) return { ok: false, erro: `O nome deve ter no máximo ${MAX_NOME} caracteres` };
  if (!mensagem) return { ok: false, erro: "Escreva a mensagem da promoção" };
  if (mensagem.length > MAX_MENSAGEM) return { ok: false, erro: `A mensagem deve ter no máximo ${MAX_MENSAGEM} caracteres` };
  return { ok: true, nome, mensagem };
}

// Mascara para mostrar na previa: 55 11 9****-1234
const mascararTelefone = (t) => {
  const d = String(t || "");
  return d.length > 6 ? `${d.slice(0, 4)}*****${d.slice(-4)}` : "****";
};

// Busca os leads elegiveis, normaliza o telefone e tira repetidos (mesmo numero em 2 cadastros = 1 envio).
async function selecionarDestinatarios(db, filtrosBrutos, empresaId) {
  const { where, params, filtros } = montarFiltroLeads(filtrosBrutos, empresaId);
  const [rows] = await db.execute(
    `SELECT id, nome, telefone FROM leads WHERE ${where} ORDER BY id ASC LIMIT ${MAX_DESTINATARIOS * 2}`,
    params
  );
  // 1) telefones validos e sem repeticao
  const vistos = new Set();
  const candidatos = [];
  let invalidos = 0;
  let duplicados = 0;
  for (const r of rows) {
    const tel = normalizarTelefone(r.telefone);
    if (!tel) { invalidos++; continue; }
    if (vistos.has(tel)) { duplicados++; continue; }
    vistos.add(tel);
    candidatos.push({ lead_id: r.id, nome: r.nome || null, telefone: tel });
  }
  // 2) lista "Nao perturbe" (quem respondeu SAIR sem ser lead, importados...): fora ja na previa, para o total nao enganar.
  // O worker continua conferindo no envio (quem entrar na lista depois tambem nao recebe).
  const fora = new Set();
  for (let i = 0; i < candidatos.length; i += 1000) {
    const lote = candidatos.slice(i, i + 1000).map((c) => c.telefone);
    for (const f of await naoPerturbe.bloqueados(empresaId, lote)) fora.add(f);
  }
  const elegiveis = fora.size ? candidatos.filter((c) => !fora.has(naoPerturbe.fim10(c.telefone))) : candidatos;
  const bloqueados = candidatos.length - elegiveis.length;
  const destinatarios = elegiveis.slice(0, MAX_DESTINATARIOS);
  return { destinatarios, invalidos, duplicados, bloqueados, filtros, limite: MAX_DESTINATARIOS, excedeu: elegiveis.length > MAX_DESTINATARIOS };
}

module.exports = {
  sanitizarFiltros, montarFiltroLeads, montarMensagem, validarEnvio, mascararTelefone,
  selecionarDestinatarios, primeiroNome, RODAPE, MAX_MENSAGEM, MAX_DESTINATARIOS,
};
