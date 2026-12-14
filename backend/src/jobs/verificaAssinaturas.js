/**
 * Job (cron horario): assinaturas SaaS.
 *  1. trial/ativa com periodo passado -> status 'vencida' (o middleware ja bloqueia pela data;
 *     isto mantem o status coerente para telas/relatorios)
 *  2. avisos por WhatsApp (instancia da plataforma = SITE_EMPRESA_ID): D-3 e no vencimento,
 *     1 vez cada (assinaturas.ultimo_aviso), sem bloquear o job se o envio falhar.
 *
 * Usage: node src/jobs/verificaAssinaturas.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const db = require('../../db');
const { invalidar, tabelaInexistente } = require('../utils/assinatura');
const { envioCertamenteFalhou, criarContadorTentativas } = require('../utils/erroEnvioWhatsapp');
const { criarTrava } = require('../utils/travaJob');

const MAX_TENTATIVAS = 3;
// Tentativas de aviso por assinatura+tipo (memoria do processo): erro transitorio (Evolution fora) tenta de
// novo na rodada seguinte; numero que sempre falha para na 3a e e' marcado como tratado.
const tentativas = criarContadorTentativas();
const trava = criarTrava('assinaturas', 15 * 60 * 1000);

const FIM = "IF(a.status = 'trial', a.trial_ate, a.vence_em)";

function mensagem(tipo, nome, dataFim) {
  const data = new Date(dataFim).toLocaleDateString('pt-BR');
  if (tipo === 'd3') return `Olá, ${nome}! Sua assinatura do sistema vence em ${data}. Renove pelo painel (menu Assinatura) para não perder o acesso.`;
  return `Olá, ${nome}! Sua assinatura venceu em ${data}. Renove pelo painel (menu Assinatura) para continuar usando o sistema.`;
}

async function avisar(tipo, empresaPlataforma) {
  const cond = tipo === 'd3'
    ? `a.status IN ('trial','ativa') AND ${FIM} > NOW() AND ${FIM} <= DATE_ADD(NOW(), INTERVAL 3 DAY) AND a.ultimo_aviso IS NULL`
    : `a.status = 'vencida' AND (a.ultimo_aviso IS NULL OR a.ultimo_aviso = 'd3')`;
  const [rows] = await db.query(
    `SELECT a.id, e.nome, e.telefone, ${FIM} AS fim
       FROM assinaturas a JOIN empresas e ON e.id = a.empresa_id WHERE ${cond}`
  );
  if (!rows.length) return;
  const { enviarMensagemEstrita } = require('../controllers/whatsappController');
  for (const r of rows) {
    const chave = `${r.id}:${tipo}`;
    // Sem telefone nao ha o que enviar: marca como tratado para nao repetir toda hora.
    if (!r.telefone) {
      await db.query('UPDATE assinaturas SET ultimo_aviso = ? WHERE id = ?', [tipo, r.id]);
      continue;
    }
    try {
      await enviarMensagemEstrita(r.telefone, mensagem(tipo, r.nome, r.fim), empresaPlataforma);
    } catch (err) {
      if (envioCertamenteFalhou(err)) {
        const n = tentativas.incrementar(chave);
        console.error(`[verificaAssinaturas] aviso ${tipo} falhou (assinatura ${r.id}, tentativa ${n}/${MAX_TENTATIVAS}):`, err.message);
        if (n < MAX_TENTATIVAS) continue; // nao grava: a proxima rodada tenta de novo
      } else {
        // Timeout/5xx: a mensagem pode ter saido; marca como tratado (abaixo) em vez de reenviar e duplicar.
        console.warn(`[verificaAssinaturas] aviso ${tipo} incerto (assinatura ${r.id}), nao sera reenviado:`, err.message);
      }
    }
    tentativas.limpar(chave);
    await db.query('UPDATE assinaturas SET ultimo_aviso = ? WHERE id = ?', [tipo, r.id]);
  }
}

async function verificaAssinaturas() {
  if (!trava.tentar()) return { pulado: true };
  const geracao = trava.ultima;
  try {
    const [r] = await db.query(
      `UPDATE assinaturas a SET a.status = 'vencida'
        WHERE a.status IN ('trial','ativa') AND ${FIM} IS NOT NULL AND ${FIM} < NOW()`
    );
    if (r.affectedRows) {
      invalidar();
      console.log(`[verificaAssinaturas] ${r.affectedRows} assinatura(s) marcada(s) como vencida(s).`);
    }
    const plataforma = parseInt(process.env.SITE_EMPRESA_ID, 10) || 1;
    await avisar('d3', plataforma);
    await avisar('d0', plataforma);
  } catch (err) {
    if (!tabelaInexistente(err)) console.error('[verificaAssinaturas] erro:', err.message);
  } finally {
    trava.soltar(geracao);
  }
}

module.exports = verificaAssinaturas;

if (require.main === module) {
  verificaAssinaturas().then(() => process.exit(0));
}
