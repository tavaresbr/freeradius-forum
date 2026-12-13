// Mantido por compatibilidade: o job vigente fica em src/jobs/verificaExpiracoes.js (entra no pacote de atualizacao).
module.exports = require('../src/jobs/verificaExpiracoes');

if (require.main === module) {
  module.exports().finally(() => process.exit(0));
}
