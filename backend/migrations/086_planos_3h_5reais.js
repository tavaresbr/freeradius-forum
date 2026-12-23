require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../db');

/**
 * Migration 086: os "Plano 60 minutos" criados por equipamento viram "Plano 3 horas" (180 min, R$ 5,00),
 * porque o Asaas nao cobra menos de R$ 5,00. So toca planos com esse nome (nao mexe em LGPD/Lead, que seguem
 * gratis, nem em planos personalizados); velocidades ficam como estao. Idempotente.
 */
async function migrate() {
  try {
    console.log('=== Migration 086: Plano 60 minutos -> Plano 3 horas (R$ 5,00) ===\n');
    const [r] = await db.execute(
      `UPDATE planos
          SET nome = 'Plano 3 horas',
              descricao = REPLACE(COALESCE(descricao, nome), 'Plano 60 minutos', 'Plano 3 horas'),
              duracao_minutos = 180,
              valor = 500
        WHERE LOWER(nome) = 'plano 60 minutos'`
    );
    console.log(`${r.affectedRows} plano(s) atualizado(s).`);
    console.log('\n=== Migration 086 concluida com sucesso! ===');
  } catch (err) {
    console.error('Erro na migration 086:', err.message);
    process.exitCode = 1;
  } finally {
    process.exit();
  }
}

migrate();
