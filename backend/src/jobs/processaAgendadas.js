// Mensagens agendadas e lembretes de retorno do atendimento WhatsApp. Roda a cada minuto (cron do server.js).
// mensagem: envia o texto na conversa. lembrete: so dispara se o cliente NAO escreveu depois de o lembrete ser criado;
// vira nota interna e reabre a conversa como nao lida. O estado vive no banco (restart do PM2 nao perde nada).
const db = require("../../db");
const { temRecurso } = require("../utils/assinatura");
const { instanciaConectada } = require("../controllers/whatsappController");
const svc = require("../services/whatsappAtendimento");
const naoPerturbe = require("../utils/naoPerturbe");
const crypto = require("crypto");
const { criarTrava } = require("../utils/travaJob");

const LOTE = 30;
const EXPIRA_HORAS = 24; // mensagem que nao conseguiu sair (WhatsApp desconectado) por tanto tempo vira erro
const trava = criarTrava("agendadas", 15 * 60 * 1000);
const ADIADO = Symbol("adiado");
const MAX_LOTES = 10; // lotes por rodada ao pular agendadas adiadas (empresa/numero desconectado)

async function fechar(id, status, erro = null) {
  await db.query("UPDATE whatsapp_agendadas SET status = ?, erro = ?, processado_em = NOW() WHERE id = ?", [status, erro, id]);
}

async function processarUma(ag, cacheEmpresa) {
  let estado = cacheEmpresa.get(ag.empresa_id);
  if (!estado) {
    estado = { recurso: await temRecurso(ag.empresa_id, "whatsapp"), conectada: null };
    cacheEmpresa.set(ag.empresa_id, estado);
  }
  if (!estado.recurso) return fechar(ag.id, "erro", "Empresa sem o recurso WhatsApp");

  // Mensagem: confere a conexao do numero DA CONVERSA ANTES de reservar a linha. Empresa/numero desconectado
  // devolve "adiado" sem tocar no status (nao fica rodando pendente->enviada->pendente) e o laco do job passa
  // a procurar outras agendadas, sem deixar uma empresa desconectada ocupar o lote das demais.
  const [[conversa]] = await db.query("SELECT * FROM whatsapp_conversas WHERE id = ? AND empresa_id = ?", [ag.conversa_id, ag.empresa_id]);
  if (conversa && ag.tipo !== "lembrete") {
    const numeroId = Number(conversa.numero_id) || 0;
    const chave = `${ag.empresa_id}:${numeroId}`;
    if (estado[chave] === undefined) estado[chave] = await instanciaConectada(ag.empresa_id, numeroId);
    if (!estado[chave]) {
      const atrasada = Date.now() - new Date(ag.enviar_em).getTime() > EXPIRA_HORAS * 3600 * 1000;
      if (atrasada) return fechar(ag.id, "erro", "WhatsApp desconectado: a mensagem não foi enviada");
      return ADIADO;
    }
  }

  // Reserva a linha (outra rodada/processo nao a pega de novo)
  const [claim] = await db.query("UPDATE whatsapp_agendadas SET status = 'enviada', processado_em = NOW() WHERE id = ? AND status = 'pendente'", [ag.id]);
  if (!claim.affectedRows) return;

  if (!conversa) return fechar(ag.id, "erro", "Conversa não existe mais");

  if (ag.tipo === "lembrete") {
    const [[resp]] = await db.query(
      "SELECT COUNT(*) AS n FROM whatsapp_mensagens WHERE empresa_id = ? AND conversa_id = ? AND direcao = 'in' AND criado_em > ?",
      [ag.empresa_id, ag.conversa_id, ag.criado_em]
    );
    if (Number(resp.n) > 0) return fechar(ag.id, "cancelada"); // o cliente ja respondeu: nada a lembrar
    const nota = `⏰ Lembrete: o cliente não respondeu.${ag.texto ? `\n${ag.texto}` : ""}`;
    await db.query(
      `INSERT INTO whatsapp_mensagens (empresa_id, conversa_id, wa_id, direcao, tipo, texto, status, admin_id)
       VALUES (?, ?, ?, 'nota', 'texto', ?, 'enviada', ?)`,
      [ag.empresa_id, ag.conversa_id, `nota_${crypto.randomUUID()}`, nota, ag.admin_id || null]
    );
    await db.query(
      "UPDATE whatsapp_conversas SET status = 'aberta', nao_lidas = nao_lidas + 1 WHERE id = ? AND empresa_id = ?",
      [ag.conversa_id, ag.empresa_id]
    );
    return;
  }

  // Mensagem para quem esta na lista Nao perturbe / pediu SAIR depois de agendar: nao envia, cancela.
  // (a resposta dentro de uma conversa aberta pelo atendente, na hora, continua livre: so o agendamento passa por aqui)
  if (conversa.telefone && (await naoPerturbe.estaBloqueado(ag.empresa_id, conversa.telefone))) {
    return fechar(ag.id, "cancelada", "Contato na lista Não perturbe");
  }

  try {
    await svc.enviarTexto(ag.empresa_id, ag.admin_id || null, conversa, ag.texto || "");
  } catch (err) {
    await fechar(ag.id, "erro", String(err.message || "Falha ao enviar").slice(0, 250));
  }
}

async function processaAgendadas() {
  if (!trava.tentar()) return;
  const geracao = trava.ultima;
  try {
    const cache = new Map();
    const adiados = []; // ids ja vistos como adiados NESTA rodada: o proximo lote os pula
    for (let lote = 0; lote < MAX_LOTES; lote++) {
      const exclusao = adiados.length ? `AND id NOT IN (${adiados.map(() => "?").join(",")})` : "";
      const [pend] = await db.query(
        `SELECT id, empresa_id, conversa_id, tipo, texto, enviar_em, criado_em, admin_id FROM whatsapp_agendadas
          WHERE status = 'pendente' AND enviar_em <= NOW() ${exclusao} ORDER BY enviar_em LIMIT ${LOTE}`,
        adiados
      );
      for (const ag of pend) {
        try { if ((await processarUma(ag, cache)) === ADIADO) adiados.push(ag.id); }
        catch (err) { console.error(`[agendadas] ${ag.id}:`, err.message); await fechar(ag.id, "erro", String(err.message).slice(0, 250)).catch(() => {}); }
      }
      if (pend.length < LOTE) break; // acabaram as pendentes alcancaveis
    }
  } catch (err) {
    if (err.code !== "ER_NO_SUCH_TABLE") throw err; // migration 052 ainda nao rodou: nada a fazer
  } finally {
    trava.soltar(geracao);
  }
}

module.exports = processaAgendadas;
