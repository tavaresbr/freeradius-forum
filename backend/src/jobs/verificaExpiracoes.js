/**
 * Expiracao de pagamentos (cron de 5 em 5 min no server.js).
 *
 * Seguro de proposito: derrubar acesso valido e' pior do que deixar um acesso vencido por mais algum tempo
 * (o FreeRADIUS ja limita pelo Max-All-Session). Para cada pagamento `approved` com `expira_em` vencido:
 *  - marca SO aquele pagamento (por id) como 'expirado';
 *  - remove o acesso (MikroTik + RADIUS) apenas se o cliente NAO tem outro pagamento `approved` vigente
 *    (mesma empresa, mesmo CPF ou, sem CPF, mesmo MAC) E nenhum dos usernames dele ainda tem saldo no RADIUS.
 * Tambem limpa os acessos temporarios (prefixos pix e pixfree) sem sessao aberta e liberados ha mais de 1 h.
 *
 * Usage: node src/jobs/verificaExpiracoes.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const db = require('../../db');
const { removerUsuarioPorMac } = require('../controllers/mikrotikAPIController');
const { verificarSaldoRadius } = require('../utils/leadUtils');
const { nomesPossiveis } = require('../utils/usernameRadius');
const { criarTrava } = require('../utils/travaJob');

const LIMITE_POR_RODADA = 200;
const trava = criarTrava("verifica-expiracoes", 30 * 60 * 1000);

const soDigitos = (v) => String(v || '').replace(/\D/g, '');

// Outro pagamento approved ainda vigente do mesmo cliente (NULL em expira_em = sem vencimento marcado = vigente).
async function temOutroVigente(p) {
  const cpf = soDigitos(p.cpf);
  const porCpf = cpf.length > 0;
  const [rows] = await db.query(
    `SELECT id FROM pagamentos
      WHERE empresa_id = ? AND status = 'approved' AND id <> ?
        AND (expira_em IS NULL OR expira_em > NOW())
        AND ${porCpf ? "REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','') = ?" : "mac = ?"}
      LIMIT 1`,
    [p.empresa_id, p.id, porCpf ? cpf : p.mac]
  );
  return rows.length > 0;
}

// Usernames RADIUS que a limpeza por MAC alcancaria: os nomes possiveis (CPF/MAC) e os vistos no radacct com esse MAC.
async function usernamesAfetados(p) {
  const cpf = soDigitos(p.cpf);
  const nomes = new Set([...(cpf ? nomesPossiveis(p.empresa_id, cpf) : []), ...nomesPossiveis(p.empresa_id, p.mac)]);
  const [vistos] = await db.query(
    `SELECT DISTINCT rc.username FROM radcheck rc
       JOIN radacct ra ON ra.username = rc.username
      WHERE ra.callingstationid = ?`,
    [p.mac]
  );
  for (const v of vistos) nomes.add(v.username);
  return [...nomes];
}

async function algumComSaldo(p) {
  for (const username of await usernamesAfetados(p)) {
    const saldo = await verificarSaldoRadius(username);
    if (saldo && saldo.existe && saldo.temSaldo) return true;
  }
  return false;
}

async function limparTemporarios() {
  const [pixAntigos] = await db.query(`
    SELECT DISTINCT rc.username FROM radcheck rc
      JOIN radius_users ru ON ru.username = rc.username AND ru.liberado_em < NOW() - INTERVAL 1 HOUR
     WHERE rc.username REGEXP '^pix(free)?_e[0-9]+_'
       AND NOT EXISTS (
         SELECT 1 FROM radacct ra WHERE ra.username = rc.username AND ra.acctstoptime IS NULL
       )
  `);
  if (pixAntigos.length > 0) {
    console.log(`[verificaExpiracoes] PIX temporarios para limpar: ${pixAntigos.length}`);
    for (const { username } of pixAntigos) {
      await db.query('DELETE FROM radcheck WHERE username = ?', [username]);
      await db.query('DELETE FROM radreply WHERE username = ?', [username]);
      await db.query('DELETE FROM radusergroup WHERE username = ?', [username]);
      await db.query('DELETE FROM radius_users WHERE username = ?', [username]);
    }
  }
  return pixAntigos.length;
}

async function verificarExpiracoes() {
  if (!trava.tentar()) return { ignorado: true };
  const geracao = trava.ultima;
  const r = { expirados: 0, removidos: 0, poupados: 0, temporarios: 0 };
  try {
    const [expirados] = await db.query(
      `SELECT p.id, p.mac, p.empresa_id, p.cpf
         FROM pagamentos p
        WHERE p.expira_em IS NOT NULL AND p.expira_em <= NOW() AND p.status = 'approved'
        ORDER BY p.expira_em ASC LIMIT ?`,
      [LIMITE_POR_RODADA]
    );

    for (const p of expirados) {
      try {
        let remover = !!p.mac && !!p.empresa_id;
        if (remover && (await temOutroVigente(p))) remover = false;
        if (remover && (await algumComSaldo(p))) remover = false;

        if (remover) {
          await removerUsuarioPorMac(p.mac, true, p.empresa_id);
          r.removidos++;
        } else {
          r.poupados++;
        }
        // Sempre por id: nunca expira o pagamento novo do mesmo MAC/IP.
        await db.query("UPDATE pagamentos SET status = 'expirado' WHERE id = ? AND status = 'approved'", [p.id]);
        r.expirados++;
      } catch (err) {
        // Um pagamento com erro nao trava os demais; fica 'approved' e e' tentado na proxima rodada.
        console.error(`[verificaExpiracoes] pagamento ${p.id}:`, err.message);
      }
    }

    r.temporarios = await limparTemporarios();
    if (r.expirados || r.temporarios) console.log('[verificaExpiracoes]', r);
    return r;
  } catch (err) {
    console.error('[verificaExpiracoes] Erro:', err);
    return { ...r, erro: err.message };
  } finally {
    trava.soltar(geracao);
  }
}

module.exports = verificarExpiracoes;

if (require.main === module) {
  verificarExpiracoes().finally(() => process.exit(0));
}
