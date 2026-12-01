require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

// Campanhas: destino estruturado do botao de cada item (WhatsApp, Telegram, Facebook, Instagram, X, Site, Ligar, E-mail).
// O link_destino continua existindo (e' gerado pelo servidor a partir destes campos). NULL em acao_tipo = item antigo (so o link).
// Idempotente: colunas checadas em INFORMATION_SCHEMA.
async function colunaExiste(conn, tabela, coluna) {
  const [rows] = await conn.execute(
    'SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [tabela, coluna]
  );
  return rows[0].cnt > 0;
}

const COLUNAS = [
  ['acao_tipo', 'VARCHAR(20) NULL'],
  ['acao_valor', 'VARCHAR(500) NULL'],
  ['acao_mensagem', 'VARCHAR(500) NULL'],
  ['acao_rotulo', 'VARCHAR(40) NULL'],
];

async function migrate() {
  const conn = await db.getConnection();
  try {
    console.log('=== Migration 081: campanha_itens (destino do botao) ===\n');
    for (const [nome, def] of COLUNAS) {
      if (!(await colunaExiste(conn, 'campanha_itens', nome))) {
        await conn.execute(`ALTER TABLE campanha_itens ADD COLUMN ${nome} ${def}`);
        console.log(`   -> ${nome} adicionada.`);
      } else {
        console.log(`   -> ${nome} ja existe.`);
      }
    }
    console.log('\n=== Migration 081 concluida com sucesso! ===');
  } catch (err) {
    console.error('Erro na migration:', err);
    throw err;
  } finally {
    conn.release();
    process.exit(0);
  }
}

migrate();
