require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

// Portal "Cadastro por celular": codigos de confirmacao enviados por WhatsApp (guardados so como hash, uso unico, validade curta).
// Idempotente (CREATE TABLE IF NOT EXISTS).
async function migrate() {
  const conn = await db.getConnection();
  try {
    console.log('=== Migration 084: celular_codigos ===\n');
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS celular_codigos (
        id INT AUTO_INCREMENT PRIMARY KEY,
        empresa_id INT NOT NULL,
        telefone VARCHAR(20) NOT NULL,
        mac VARCHAR(20) NOT NULL,
        ip VARCHAR(45) NULL,
        codigo_hash CHAR(64) NOT NULL,
        tentativas TINYINT NOT NULL DEFAULT 0,
        expira_em DATETIME NOT NULL,
        usado_em DATETIME NULL,
        criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_celcod_tel (empresa_id, telefone, criado_em),
        INDEX idx_celcod_mac (empresa_id, mac, criado_em),
        INDEX idx_celcod_ip (ip, criado_em)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    console.log('   -> tabela celular_codigos ok.');
    console.log('\n=== Migration 084 concluida com sucesso! ===');
  } catch (err) {
    console.error('Erro na migration:', err);
    throw err;
  } finally {
    conn.release();
    process.exit(0);
  }
}
migrate().catch(() => process.exit(1));
