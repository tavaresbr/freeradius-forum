const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('GET /api/grupos-permissao/admins/todos exige dono da plataforma', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/routes/grupoPermissaoRoutes.js'), 'utf8');
  assert.match(src, /router\.get\("\/admins\/todos", exigeDonoPlataforma, listarTodosAdmins\)/);
});
