/**
 * Job leve: fechar sessoes orfas no radacct.
 *
 * Sessoes com acctstoptime IS NULL cujo ultimo interim-update (acctupdatetime)
 * e mais velho que o limite sao consideradas orfas (o NAS caiu / nao mandou o
 * Accounting-Stop). Limite de 15 min so para NAS MikroTik (o assistente configura
 * radius-interim-update=5m); Omada External RADIUS, Grandstream, Intelbras e NAS
 * desconhecidos podem nao mandar interim-update, entao so passam por 24 h. Enquanto ficam abertas, o simul_count_query do FreeRADIUS
 * as conta e, com Simultaneous-Use=1, o cliente com saldo NAO consegue
 * reconectar. Fechar as orfas destrava a reconexao.
 *
 * Usage:
 *   node src/jobs/limpaSessoesOrfas.js
 *
 * Ou importar e chamar limpaSessoesOrfas() de um cron scheduler.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const db = require('../../db');

const LIMITE_MIKROTIK_MIN = 15;
const LIMITE_OUTROS_HORAS = 24;

async function limpaSessoesOrfas() {
  try {
    const [result] = await db.query(
      `UPDATE radacct
         SET acctstoptime = NOW(),
             acctterminatecause = 'Stale-Session'
       WHERE acctstoptime IS NULL
         AND (
           (acctupdatetime < NOW() - INTERVAL ? MINUTE
            AND EXISTS (SELECT 1 FROM mikrotiks m
                         WHERE m.ip COLLATE utf8mb4_unicode_ci = radacct.nasipaddress COLLATE utf8mb4_unicode_ci
                           AND m.tipo = 'mikrotik'))
           OR acctupdatetime < NOW() - INTERVAL ? HOUR
         )`,
      [LIMITE_MIKROTIK_MIN, LIMITE_OUTROS_HORAS]
    );

    const fechadas = result.affectedRows || 0;
    if (fechadas > 0) {
      console.log(`[limpaSessoesOrfas] Fechadas ${fechadas} sessoes orfas.`);
    }
    return { closed: fechadas };
  } catch (err) {
    console.error('[limpaSessoesOrfas] Erro:', err);
    throw err;
  }
}

module.exports = limpaSessoesOrfas;
module.exports.LIMITE_MIKROTIK_MIN = LIMITE_MIKROTIK_MIN;
module.exports.LIMITE_OUTROS_HORAS = LIMITE_OUTROS_HORAS;

// Run directly
if (require.main === module) {
  limpaSessoesOrfas()
    .then((result) => {
      console.log('[limpaSessoesOrfas] Concluido:', result);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[limpaSessoesOrfas] Falha:', err);
      process.exit(1);
    });
}
