require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

// mikrotiks.transferido_em: quando o equipamento mudou de empresa (NULL = nunca). As telas que ligam sessao do radacct
// a empresa pelo NAS-IP so atribuem ao dono atual as sessoes iniciadas depois dessa data (utils/nasTransferido).
// Idempotente.
async function migrate() {
  const conn = await db.getConnection();
  try {
    console.log('=== Migration 085: mikrotiks.transferido_em ===\n');
    const [r] = await conn.execute("SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mikrotiks' AND COLUMN_NAME = 'transferido_em'");
    if (!r.length) {
      await conn.execute('ALTER TABLE mikrotiks ADD COLUMN transferido_em DATETIME NULL');
      console.log('1. mikrotiks.transferido_em criada.');
    } else console.log('1. mikrotiks.transferido_em ok.');
    console.log('\n=== Migration 085 concluida! ===');
  } catch (err) {
    console.error('Erro na migracao:', err);
    process.exitCode = 1;
  } finally {
    conn.release();
    process.exit(process.exitCode || 0);
  }
}

migrate();
