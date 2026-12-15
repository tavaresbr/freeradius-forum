// Agradecimento pos-compra por WhatsApp. Roda a cada 10 min (cron do server.js).
// So empresas com config_json.pos_compra.ativo (desligado por padrao). Pagamentos aprovados cuja liberacao
// ocorreu ha pelo menos N horas e no maximo 3 dias (ligar o recurso nunca dispara o historico antigo).
// Telefone so pelo cadastro (pagamento/lead por cliente_id ou CPF; nunca por MAC). 1 envio por pagamento.
const naoPerturbe = require("../utils/naoPerturbe");
const db = require("../../db");
const { erroEvolution } = require("../utils/erroEvolution");
const { temRecurso } = require("../utils/assinatura");
const { numeroPadrao } = require("../utils/numeroEnvio");
const { instanciaConectada, enviarMensagemEstrita } = require("../controllers/whatsappController");
const { gravarLog, normalizarTelefone, renderTemplate } = require("../services/whatsappNotify");
const { mesclarComPadrao } = require("../utils/posCompra");
const { reservar } = require("../services/whatsappPosCompra");
const { envioCertamenteFalhou, criarContadorTentativas } = require("../utils/erroEnvioWhatsapp");
const { criarTrava } = require("../utils/travaJob");
const { limparTextoVar } = require("../utils/textoMensagemSegura");

const MAX_POR_RODADA = 5;
const JANELA_MAX_DIAS = 3;
const INTERVALO_MS = [3000, 8000];

const MAX_TENTATIVAS = 3;
// Falhas de envio por pagamento (memoria do processo): erro transitorio (Evolution fora) devolve a reserva e tenta
// de novo na rodada seguinte; na 3a falha o item fica como tratado (numero invalido nao e' insistido para sempre).
const tentativas = criarContadorTentativas();
const trava = criarTrava("pos-compra", 15 * 60 * 1000);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const intervalo = () => INTERVALO_MS[0] + Math.floor(Math.random() * (INTERVALO_MS[1] - INTERVALO_MS[0]));
const primeiroNome = (n) => limparTextoVar(String(n || "").trim().split(/\s+/)[0], "cliente"); // sem URL/dominio (rele de link)

async function empresasComPosCompra() {
  const [rows] = await db.query("SELECT empresa_id, config_json FROM empresa_configs WHERE config_type = 'whatsapp' AND config_json LIKE '%pos_compra%'");
  const out = [];
  for (const r of rows) {
    try {
      const cfg = typeof r.config_json === "string" ? JSON.parse(r.config_json) : r.config_json;
      if (cfg?.pos_compra && mesclarComPadrao(cfg.pos_compra).ativo) out.push({ empresaId: r.empresa_id, pos: mesclarComPadrao(cfg.pos_compra) });
    } catch { /* config ilegivel: ignora */ }
  }
  return out;
}

const SQL_PAGAMENTOS = `
  SELECT pg.id, pg.cliente_id, pg.cpf, pg.telefone, pg.nome_plano
    FROM pagamentos pg
   WHERE pg.empresa_id = ? AND pg.status = 'approved' AND pg.liberado_em IS NOT NULL
     AND pg.liberado_em <= DATE_SUB(NOW(), INTERVAL ? HOUR)
     AND pg.liberado_em >= DATE_SUB(NOW(), INTERVAL ? DAY)
     AND NOT EXISTS (SELECT 1 FROM whatsapp_pos_compra w WHERE w.empresa_id = pg.empresa_id AND w.etapa = 'agradecimento' AND w.referencia_id = pg.id)
   ORDER BY pg.liberado_em LIMIT 50`;

async function processarEmpresa({ empresaId, pos }, dormirFn) {
  if (!(await temRecurso(empresaId, "whatsapp"))) return 0;
  if (await naoPerturbe.emSilencio(empresaId, "pos_compra")) return 0; // adia: nada e reservado
  const numero = await numeroPadrao(empresaId);
  if (!(await instanciaConectada(empresaId, numero))) return 0;
  const [pagamentos] = await db.query(SQL_PAGAMENTOS, [empresaId, pos.horas_apos, JANELA_MAX_DIAS]);
  const [[emp]] = await db.query("SELECT nome FROM empresas WHERE id = ?", [empresaId]).catch(() => [[{}]]);
  const jaNaRodada = new Set();
  let enviados = 0;
  for (const p of pagamentos) {
    if (enviados >= MAX_POR_RODADA) break;
    let lead = null;
    if (p.cliente_id) [[lead]] = await db.query("SELECT id, nome, telefone, whatsapp_optout FROM leads WHERE id = ? AND empresa_id = ?", [p.cliente_id, empresaId]);
    if (!lead && p.cpf) {
      const cpf = String(p.cpf).replace(/\D/g, "");
      if (cpf.length === 11) [[lead]] = await db.query(
        "SELECT id, nome, telefone, whatsapp_optout FROM leads WHERE empresa_id = ? AND REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','') = ? ORDER BY id LIMIT 1", [empresaId, cpf]);
    }
    if (lead && Number(lead.whatsapp_optout) === 1) { await reservar(empresaId, "agradecimento", p.id); continue; }
    // Telefone do cadastro (lead da empresa) primeiro; o do pagamento so quando o lead nao tem telefone valido.
    const telefone = normalizarTelefone(lead?.telefone) || normalizarTelefone(p.telefone);
    if (!telefone) { await reservar(empresaId, "agradecimento", p.id); continue; } // sem telefone: nao tenta de novo
    if (await naoPerturbe.estaBloqueado(empresaId, telefone)) { await reservar(empresaId, "agradecimento", p.id); continue; }
    if (jaNaRodada.has(telefone)) { await reservar(empresaId, "agradecimento", p.id); continue; } // varias compras do mesmo numero: 1 mensagem
    if (!(await reservar(empresaId, "agradecimento", p.id))) continue;
    jaNaRodada.add(telefone);
    const mensagem = renderTemplate(pos.msg_agradecimento, { nome: primeiroNome(lead?.nome), plano: p.nome_plano || "", empresa: emp?.nome || "" }).trim();
    try {
      await enviarMensagemEstrita(telefone, mensagem, empresaId, numero);
      await gravarLog({ empresa_id: empresaId, telefone, mensagem, contexto_tipo: "pos_compra", referencia_id: p.id, status: "ok" });
      tentativas.limpar(`${empresaId}:${p.id}`);
    } catch (err) {
      const msg = String(erroEvolution(err)).slice(0, 500);
      const chave = `${empresaId}:${p.id}`;
      if (envioCertamenteFalhou(err)) {
        await gravarLog({ empresa_id: empresaId, telefone, mensagem, contexto_tipo: "pos_compra", referencia_id: p.id, status: "erro", erro_msg: msg });
        const n = tentativas.incrementar(chave);
        if (n < MAX_TENTATIVAS) await db.query("DELETE FROM whatsapp_pos_compra WHERE empresa_id = ? AND etapa = 'agradecimento' AND referencia_id = ?", [empresaId, p.id]).catch(() => {});
        else tentativas.limpar(chave);
      } else {
        // Timeout/5xx: a mensagem pode ter saido. Mantem a reserva (nao reenvia) e deixa o incerto registrado.
        tentativas.limpar(chave);
        await gravarLog({ empresa_id: empresaId, telefone, mensagem, contexto_tipo: "pos_compra", referencia_id: p.id, status: "erro", erro_msg: `envio incerto, nao reenviado: ${msg}` });
        console.warn(`[pos-compra] envio incerto (pagamento ${p.id}), reserva mantida: ${msg}`);
      }
    }
    enviados++;
    if (enviados < MAX_POR_RODADA) await dormirFn(intervalo());
  }
  return enviados;
}

async function posCompra(opts = {}) {
  if (!trava.tentar()) return { pulado: true };
  const geracao = trava.ultima;
  try {
    let total = 0;
    for (const e of await empresasComPosCompra()) {
      try { total += await processarEmpresa(e, opts.dormir || dormir); }
      catch (err) { if (err.code !== "ER_NO_SUCH_TABLE") console.error(`[pos-compra] empresa ${e.empresaId}:`, err.message); }
    }
    return { enviados: total };
  } finally {
    trava.soltar(geracao);
  }
}

module.exports = posCompra;
module.exports.MAX_TENTATIVAS = MAX_TENTATIVAS;

if (require.main === module) {
  posCompra().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
