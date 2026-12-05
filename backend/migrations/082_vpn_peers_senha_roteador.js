require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

// empresa_vpn_peers.senha_roteador: senha PROPRIA do roteador de cada peer MikroTik (gerada ao criar o peer).
// Antes a mesma ROUTER_ADMIN_PASSWORD ia no script de todas as empresas. Idempotente; peers antigos ficam
// NULL e seguem com a senha do .env (trocar a senha no roteador e no cadastro do equipamento para sair dela).

async function colunaExiste(conn, t, c) {
  const [r] = await conn.execute('SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [t, c]);
  return r.length > 0;
}

async function migrate() {
  const conn = await db.getConnection();
  try {
    console.log('=== Migration 082: senha propria do roteador por peer ===\n');
    if (!(await colunaExiste(conn, 'empresa_vpn_peers', 'senha_roteador'))) {
      await conn.execute("ALTER TABLE empresa_vpn_peers ADD COLUMN senha_roteador VARCHAR(64) NULL");
      console.log('1. empresa_vpn_peers.senha_roteador criada.');
    } else console.log('1. empresa_vpn_peers.senha_roteador ok.');
    console.log('\n=== Migration 082 concluida! ===');
  } catch (err) {
    console.error('Erro na migracao:', err);
    process.exitCode = 1;
  } finally {
    conn.release();
    process.exit(process.exitCode || 0);
  }
}

migrate();
