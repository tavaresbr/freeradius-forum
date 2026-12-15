require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

// update_files.encoding: 'utf8' (texto) ou 'base64' (arquivo binario, ex.: imagem em frontend/src).
// So age se a tabela update_files existir (servidor mestre). Idempotente.

async function tabelaExiste(conn, t) {
  const [r] = await conn.execute('SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [t]);
  return r.length > 0;
}
async function colunaExiste(conn, t, c) {
  const [r] = await conn.execute('SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [t, c]);
  return r.length > 0;
}

async function migrate() {
  const conn = await db.getConnection();
  try {
    console.log('=== Migration 083: update_files.encoding ===\n');
    if (!(await tabelaExiste(conn, 'update_files'))) {
      console.log('1. Tabela update_files nao existe (servidor sem publicacao): nada a fazer.');
    } else if (!(await colunaExiste(conn, 'update_files', 'encoding'))) {
      await conn.execute("ALTER TABLE update_files ADD COLUMN encoding VARCHAR(10) NOT NULL DEFAULT 'utf8'");
      console.log('1. update_files.encoding criada.');
    } else console.log('1. update_files.encoding ok.');
    console.log('\n=== Migration 083 concluida! ===');
  } catch (err) {
    console.error('Erro na migracao:', err);
    process.exitCode = 1;
  } finally {
    conn.release();
    process.exit(process.exitCode || 0);
  }
}

migrate();
