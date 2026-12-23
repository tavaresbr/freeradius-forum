require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

// Guarda o codigo PIX gerado (copia-e-cola + QR) em pagamentos: quando o cliente volta do app do banco e a janela
// do portal foi fechada, o servidor devolve o MESMO PIX em vez de gerar outro. Idempotente.
async function colExists(table, col) {
  const [rows] = await db.execute(
    "SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
    [table, col]
  );
  return rows[0].cnt > 0;
}

async function migrate() {
  try {
    console.log('=== Migration 087: PIX retomavel (pagamentos.pix_copia_cola / pix_qr) ===');
    if (!(await colExists('pagamentos', 'pix_copia_cola'))) {
      await db.execute('ALTER TABLE pagamentos ADD COLUMN pix_copia_cola TEXT NULL');
      console.log('   -> pix_copia_cola adicionada');
    } else console.log('   -> pix_copia_cola ja existe');
    if (!(await colExists('pagamentos', 'pix_qr'))) {
      await db.execute('ALTER TABLE pagamentos ADD COLUMN pix_qr MEDIUMTEXT NULL');
      console.log('   -> pix_qr adicionada');
    } else console.log('   -> pix_qr ja existe');
    console.log('=== Migration 087 concluida ===');
  } catch (err) {
    console.error('Erro na migration:', err);
    process.exitCode = 1;
  } finally {
    process.exit();
  }
}

migrate();
