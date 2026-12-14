// Mensagens automaticas da PLATAFORMA para as empresas-clientes (boas-vindas ao cadastrar e lembrete de
// ativacao), enviadas pelo CHAT do sistema (aba WhatsApp > Conversas) da empresa da plataforma (SITE_EMPRESA_ID):
// a mensagem fica na conversa e a resposta da empresa-cliente volta para a mesma conversa.
// Nunca lanca para quem chamou: devolve { ok, motivo }. Config em plataforma_configs (chave 'boas_vindas').
const db = require("../../db");
const { instanciaConectada, formatarNumeroComNonoDigito } = require("../controllers/whatsappController");
const atendimento = require("./whatsappAtendimento");
const { gravarLog, normalizarTelefone, renderTemplate } = require("./whatsappNotify");
const { temColuna } = require("../utils/schemaCache");
const { mesclarConfig, montarVars, linkPainelDaEmpresa } = require("../utils/boasVindas");

const plataformaId = () => parseInt(process.env.SITE_EMPRESA_ID, 10) || 1;
const curto = (t, n = 80) => String(t || "").replace(/\s+/g, " ").slice(0, n);

async function obterConfig() {
  try {
    const [[row]] = await db.query("SELECT config_json FROM plataforma_configs WHERE chave = 'boas_vindas'");
    const cfg = row && (typeof row.config_json === "string" ? JSON.parse(row.config_json) : row.config_json);
    return mesclarConfig(cfg);
  } catch {
    return mesclarConfig(null);
  }
}

async function salvarConfig(config) {
  await db.query(
    "INSERT INTO plataforma_configs (chave, config_json) VALUES ('boas_vindas', ?) ON DUPLICATE KEY UPDATE config_json = VALUES(config_json)",
    [JSON.stringify(config)]
  );
}

// Trilha em empresa_historico (migration 070); falha em gravar nao desfaz o envio.
async function registrarHistorico(empresaId, adminId, acao, texto) {
  try {
    await db.query("INSERT INTO empresa_historico (empresa_id, admin_id, acao, detalhes) VALUES (?, ?, ?, ?)", [empresaId, adminId || null, acao, texto || null]);
  } catch (err) {
    if (err && err.code !== "ER_NO_SUCH_TABLE") console.error("[boas-vindas] historico:", err.message);
  }
}

async function carregarEmpresa(empresaId) {
  const [[emp]] = await db.query("SELECT id, nome, slug, telefone, criado_em FROM empresas WHERE id = ?", [empresaId]);
  if (!emp) return null;
  let plano = "", trialAte = null, venceEm = null;
  try {
    const [[a]] = await db.query(
      `SELECT p.nome AS plano, a.trial_ate, a.vence_em FROM assinaturas a LEFT JOIN saas_planos p ON p.id = a.plano_id WHERE a.empresa_id = ?`, [empresaId]);
    if (a) { plano = a.plano || ""; trialAte = a.trial_ate; venceEm = a.vence_em; }
  } catch { /* sem assinatura: so o nome */ }
  return { ...emp, plano, trialAte, venceEm };
}

const variaveis = (emp, { sanitizar = false } = {}) => {
  const v = montarVars({ empresa: emp, plano: emp.plano, trialAte: emp.trialAte, venceEm: emp.venceEm, linkPainel: linkPainelDaEmpresa(emp.slug) });
  if (sanitizar) { v.nome = limparTextoVar(v.nome) || "tudo bem"; v.empresa = limparTextoVar(v.empresa); }
  return v;
};

// Nome da empresa/contato e' texto digitado por quem se cadastra: nas mensagens AUTOMATICAS (saem do numero da
// plataforma) vira texto simples (sem URL, sem quebra de linha, ate 60 caracteres), para o numero nao virar canal de
// spam/phishing com o texto de um atacante.
// Dominio sem esquema ("bit.ly/x", "loja.com.br"): so remove token com rotulo.TLD de uma lista de TLDs reais. "Sr. Joao",
// "Provedor Ltda." e "S.A." seguem legiveis (nao ha TLD de verdade logo depois do ponto).
const TLDS = "com|net|org|edu|gov|mil|int|info|biz|name|pro|app|dev|io|co|me|ly|gl|gd|tk|ml|ga|cf|gq|xyz|top|site|online|store|shop|link|click|live|club|cc|tv|ws|to|vc|sh|ai|fm|us|uk|br|ar|pt|es|fr|de|it|nl|ru|cn|jp|in|mx|cl|pe|uy|py|bo|ve|ec|za|au|ca|eu|asia|tech|cloud|page|wiki|bz|im|gg|be|ch|se|no|pl|tr|ir|id|vn|ng|ke|gle|day|cam|vip|ink|ooo|help|cyou|icu|rest|buzz|work|fun";
const DOMINIO_SEM_ESQUEMA = new RegExp(`(?<![\\w@.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLDS})(?![a-z0-9-])(?::\\d+)?(?:[/?#]\\S*)?`, "gi");

function limparTextoVar(valor, max = 60) {
  return String(valor || "")
    .replace(/(?:https?:\/\/|www\.)\S*/gi, " ")
    .replace(/https?/gi, " ")
    .replace(DOMINIO_SEM_ESQUEMA, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

// Boas-vindas automaticas: no maximo 1 por telefone (10 ultimos digitos) a cada 24 h, mesmo para empresas diferentes
// (varios cadastros com o mesmo numero nao transformam o WhatsApp da plataforma em canal de spam). Consulta o
// whatsapp_logs; se a tabela faltar, a memoria do processo cobre. O envio manual do dono nao passa por aqui.
const JANELA_TELEFONE_MS = 24 * 3600 * 1000;
const enviadosPorTelefone = new Map();
// Poda o que ja passou da janela de 24 h (o Map nao cresce para sempre).
function podarEnviados(agora = Date.now()) {
  for (const [k, t] of enviadosPorTelefone) if (agora - t >= JANELA_TELEFONE_MS) enviadosPorTelefone.delete(k);
}
async function telefoneJaRecebeu(tel) {
  const fim = String(tel).slice(-10);
  const t = enviadosPorTelefone.get(fim);
  if (t && Date.now() - t < JANELA_TELEFONE_MS) return true;
  try {
    const [[r]] = await db.query(
      `SELECT COUNT(*) AS n FROM whatsapp_logs
        WHERE empresa_id = ? AND contexto_tipo = 'boas_vindas_empresa' AND status = 'ok'
          AND criado_em >= DATE_SUB(NOW(), INTERVAL 24 HOUR) AND RIGHT(telefone, 10) = ?`,
      [plataformaId(), fim]
    );
    return Number(r && r.n) > 0;
  } catch {
    return false; // tabela ausente: so a memoria vale
  }
}

// Conversa da empresa-cliente na caixa de entrada da plataforma (acha pelo telefone, senao cria; mesmo criterio de
// "Nova conversa" do chat). Lanca { status } quando o telefone nao serve.
async function abrirConversa(emp) {
  const tel = normalizarTelefone(emp.telefone);
  if (!tel) throw Object.assign(new Error("Esta empresa não tem um telefone válido cadastrado."), { status: 400 });
  const plat = plataformaId();
  let [[conversa]] = await db.query(
    "SELECT * FROM whatsapp_conversas WHERE empresa_id = ? AND telefone IS NOT NULL AND RIGHT(telefone, 10) = ? ORDER BY id LIMIT 1",
    [plat, tel.slice(-10)]
  );
  if (!conversa) {
    const jid = `${formatarNumeroComNonoDigito(tel)}@s.whatsapp.net`;
    const [ins] = await db.query(
      `INSERT INTO whatsapp_conversas (empresa_id, jid, telefone, nome, ultima_msg_em)
       VALUES (?, ?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
      [plat, jid, tel, String(emp.nome || "").slice(0, 150) || null]
    );
    [[conversa]] = await db.query("SELECT * FROM whatsapp_conversas WHERE id = ? AND empresa_id = ?", [ins.insertId, plat]);
  }
  return conversa;
}

// Envia pelo chat e registra log; lanca se o envio falhar. Devolve a conversa.
async function enviar(emp, tel, texto, contexto, { adminId = null, automatica = false } = {}) {
  const conversa = await abrirConversa(emp);
  try {
    await atendimento.enviarTexto(plataformaId(), adminId, conversa, texto, { automatica });
    await gravarLog({ empresa_id: plataformaId(), telefone: tel, mensagem: texto, contexto_tipo: contexto, referencia_id: emp.id, status: "ok" });
  } catch (err) {
    await gravarLog({ empresa_id: plataformaId(), telefone: tel, mensagem: texto, contexto_tipo: contexto, referencia_id: emp.id, status: "erro", erro_msg: err.message });
    throw err;
  }
  return conversa;
}

// Abre (ou cria) a conversa da empresa no chat da plataforma: o painel navega ate ela.
async function abrirConversaDaEmpresa(empresaId) {
  const emp = await carregarEmpresa(empresaId);
  if (!emp) throw Object.assign(new Error("Empresa não encontrada"), { status: 404 });
  const conversa = await abrirConversa(emp);
  const [[p]] = await db.query("SELECT slug FROM empresas WHERE id = ?", [plataformaId()]);
  return { id: conversa.id, plataformaId: plataformaId(), plataformaSlug: p ? p.slug : null };
}

// Boas-vindas. opts.forcar = reenvio manual (ignora "desligada" e "ja enviada").
async function enviarBoasVindas(empresaId, opts = {}) {
  try {
    if (Number(empresaId) === plataformaId()) return { ok: false, motivo: "empresa_da_plataforma" };
    if (!(await temColuna("empresas", "boas_vindas_em"))) return { ok: false, motivo: "sem_migration" };
    const cfg = await obterConfig();
    if (!opts.forcar && !cfg.ativo) return { ok: false, motivo: "desligada" };
    const emp = await carregarEmpresa(empresaId);
    if (!emp) return { ok: false, motivo: "empresa_inexistente" };
    const tel = normalizarTelefone(emp.telefone);
    if (!tel) return { ok: false, motivo: "telefone_invalido" };
    if (!(await instanciaConectada(plataformaId()))) return { ok: false, motivo: "whatsapp_desconectado" };

    if (!opts.forcar && (await telefoneJaRecebeu(tel))) {
      // Marca como tratada: sem isso o job reabriria a mesma empresa a cada rodada por 24 h.
      await db.query("UPDATE empresas SET boas_vindas_em = NOW() WHERE id = ? AND boas_vindas_em IS NULL", [empresaId]).catch(() => {});
      return { ok: false, motivo: "telefone_repetido" };
    }

    // Reserva atomica: dois disparos (cadastro + job) nunca mandam duas vezes.
    let reservou = false;
    if (!opts.forcar) {
      const [r] = await db.query("UPDATE empresas SET boas_vindas_em = NOW() WHERE id = ? AND boas_vindas_em IS NULL", [empresaId]);
      if (!r.affectedRows) return { ok: false, motivo: "ja_enviada" };
      reservou = true;
    }
    try {
      await enviar(emp, tel, renderTemplate(cfg.mensagem, variaveis(emp, { sanitizar: !opts.forcar })), "boas_vindas_empresa", { adminId: opts.forcar ? opts.adminId : null, automatica: !opts.forcar });
      podarEnviados();
      enviadosPorTelefone.set(String(tel).slice(-10), Date.now());
    } catch (err) {
      if (reservou) await db.query("UPDATE empresas SET boas_vindas_em = NULL WHERE id = ?", [empresaId]).catch(() => {});
      return { ok: false, motivo: "erro_envio", erro: err.message };
    }
    if (opts.forcar) await db.query("UPDATE empresas SET boas_vindas_em = NOW() WHERE id = ?", [empresaId]).catch(() => {});
    await registrarHistorico(empresaId, opts.adminId, "boas_vindas", opts.forcar ? "Reenviada manualmente" : "Enviada automaticamente");
    return { ok: true };
  } catch (err) {
    console.error("[boas-vindas] erro:", err.message);
    return { ok: false, motivo: "erro", erro: err.message };
  }
}

// Lembrete 48 h depois, so para empresa SEM equipamento. 1 vez (marcado em empresa_historico).
async function enviarLembreteAtivacao(empresaId) {
  try {
    const cfg = await obterConfig();
    if (!cfg.lembrete_ativacao.ativo) return { ok: false, motivo: "desligado" };
    const emp = await carregarEmpresa(empresaId);
    if (!emp) return { ok: false, motivo: "empresa_inexistente" };
    const tel = normalizarTelefone(emp.telefone);
    if (!tel) return { ok: false, motivo: "telefone_invalido" };
    const [[eq]] = await db.query("SELECT COUNT(*) AS n FROM mikrotiks WHERE empresa_id = ?", [empresaId]);
    if (Number(eq.n) > 0) return { ok: false, motivo: "ja_tem_equipamento" };
    if (!(await instanciaConectada(plataformaId()))) return { ok: false, motivo: "whatsapp_desconectado" };
    // Sem a tabela de historico nao ha como garantir "1 vez": melhor nao enviar.
    const [[ja]] = await db.query("SELECT COUNT(*) AS n FROM empresa_historico WHERE empresa_id = ? AND acao = 'lembrete_ativacao'", [empresaId]);
    if (Number(ja.n) > 0) return { ok: false, motivo: "ja_enviado" };
    await registrarHistorico(empresaId, null, "lembrete_ativacao", "Lembrete de ativação enviado");
    try {
      await enviar(emp, tel, renderTemplate(cfg.lembrete_ativacao.mensagem, variaveis(emp, { sanitizar: true })), "lembrete_ativacao_empresa", { automatica: true });
    } catch (err) {
      await db.query("DELETE FROM empresa_historico WHERE empresa_id = ? AND acao = 'lembrete_ativacao'", [empresaId]).catch(() => {});
      return { ok: false, motivo: "erro_envio", erro: err.message };
    }
    return { ok: true };
  } catch (err) {
    if (err && err.code !== "ER_NO_SUCH_TABLE") console.error("[boas-vindas] lembrete:", err.message);
    return { ok: false, motivo: "erro" };
  }
}

// Mensagem avulsa do dono da plataforma. Lanca { status, message } para a rota traduzir.
async function enviarManual(empresaId, texto, adminId) {
  const emp = await carregarEmpresa(empresaId);
  if (!emp) throw Object.assign(new Error("Empresa não encontrada"), { status: 404 });
  const tel = normalizarTelefone(emp.telefone);
  if (!tel) throw Object.assign(new Error("Esta empresa não tem um telefone válido cadastrado."), { status: 400 });
  if (!(await instanciaConectada(plataformaId()))) {
    throw Object.assign(new Error("O WhatsApp da plataforma não está conectado. Conecte em Integrações ou use o botão Abrir WhatsApp."), { status: 409 });
  }
  const final = renderTemplate(texto, variaveis(emp));
  let conversa;
  try {
    conversa = await enviar(emp, tel, final, "plataforma_empresa", { adminId });
  } catch (err) {
    throw Object.assign(new Error("Não foi possível enviar a mensagem agora."), { status: err.status || 502 });
  }
  await registrarHistorico(empresaId, adminId, "whatsapp_enviado", curto(final));
  return { ok: true, conversa_id: conversa.id };
}

module.exports = { obterConfig, salvarConfig, enviarBoasVindas, enviarLembreteAtivacao, enviarManual, abrirConversaDaEmpresa, carregarEmpresa, variaveis, limparTextoVar, plataformaId, podarEnviados, _enviadosPorTelefone: enviadosPorTelefone };
