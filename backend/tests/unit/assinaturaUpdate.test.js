const test = require('node:test');
const assert = require('node:assert');
const a = require('../../src/utils/assinaturaUpdate');

const par = a.gerarPar();
const privada = a.chavePrivada({ UPDATE_SIGNING_KEY: par.privada });
const publica = a.chavePublica({ UPDATE_PUBLIC_KEY: par.publica }, '');
const files = [{ path: 'backend/src/x.js', content: 'console.log(1)', action: 'write', encoding: 'utf8' }, { path: 'frontend/src/y.png', content: 'aGk=', action: 'write', encoding: 'base64' }];
const migrations = [{ sql: 'ALTER TABLE t ADD c INT', ordem: 1 }];

test('pacote assinado pelo mestre confere; ida e volta por JSON nao muda o resumo', () => {
  const ass = a.assinarPacote('u-10', files, migrations, privada);
  const viaRede = JSON.parse(JSON.stringify({ files, migrations }));
  assert.strictEqual(a.verificarPacote('u-10', viaRede.files, viaRede.migrations, ass, publica), true);
});

test('qualquer alteracao invalida: conteudo, caminho, SQL, arquivo a mais, outro id', () => {
  const ass = a.assinarPacote('u-10', files, migrations, privada);
  const copia = () => JSON.parse(JSON.stringify({ files, migrations }));
  let c = copia(); c.files[0].content = 'require("child_process").exec("x")';
  assert.strictEqual(a.verificarPacote('u-10', c.files, c.migrations, ass, publica), false);
  c = copia(); c.files[0].path = 'backend/server.js';
  assert.strictEqual(a.verificarPacote('u-10', c.files, c.migrations, ass, publica), false);
  c = copia(); c.migrations[0].sql = 'DROP TABLE admins';
  assert.strictEqual(a.verificarPacote('u-10', c.files, c.migrations, ass, publica), false);
  c = copia(); c.files.push({ path: 'backend/src/z.js', content: 'x' });
  assert.strictEqual(a.verificarPacote('u-10', c.files, c.migrations, ass, publica), false);
  assert.strictEqual(a.verificarPacote('u-11', files, migrations, ass, publica), false);
});

test('sem assinatura, assinatura lixo ou de outra chave: recusa', () => {
  assert.strictEqual(a.verificarPacote('u-10', files, migrations, undefined, publica), false);
  assert.strictEqual(a.verificarPacote('u-10', files, migrations, '', publica), false);
  assert.strictEqual(a.verificarPacote('u-10', files, migrations, 'nao-e-base64!!', publica), false);
  const outra = a.chavePrivada({ UPDATE_SIGNING_KEY: a.gerarPar().privada });
  assert.strictEqual(a.verificarPacote('u-10', files, migrations, a.assinarPacote('u-10', files, migrations, outra), publica), false);
});

test('chaves: vazio = null; env vale no lugar da constante', () => {
  assert.strictEqual(a.chavePrivada({}), null);
  assert.strictEqual(a.chavePublica({}, ''), null);
  assert.ok(a.chavePublica({}, par.publica));
  assert.ok(a.chavePublica({ UPDATE_PUBLIC_KEY: par.publica }, 'lixo'));
});

test('servidor de atualizacao: so https (http so com UPDATE_PERMITIR_HTTP=1)', () => {
  assert.strictEqual(a.urlServidorSegura('https://mestre.exemplo.com', {}), true);
  assert.strictEqual(a.urlServidorSegura('http://mestre.exemplo.com', {}), false);
  assert.strictEqual(a.urlServidorSegura('http://10.0.0.5:3001', { UPDATE_PERMITIR_HTTP: '1' }), true);
  for (const u of ['', 'ftp://x', 'mestre.exemplo.com', 'https://user:senha@mestre.exemplo.com', null]) assert.strictEqual(a.urlServidorSegura(u, {}), false, String(u));
});

test('UPDATE_EXIGIR_ASSINATURA: sem chave publica aborta; sem exigir segue com aviso (padrao antigo)', () => {
  const r1 = a.conferirAssinatura('u-1', files, migrations, 'x', { UPDATE_EXIGIR_ASSINATURA: '1' }, '');
  assert.strictEqual(r1.ok, false);
  assert.match(r1.mensagem, /nada foi aplicado/);
  const r2 = a.conferirAssinatura('u-1', files, migrations, undefined, {}, '');
  assert.deepStrictEqual([r2.ok, r2.nivel], [true, 'aviso']);
  assert.strictEqual(a.exigirAssinatura({ UPDATE_EXIGIR_ASSINATURA: '1' }), true);
  assert.strictEqual(a.exigirAssinatura({ UPDATE_EXIGIR_ASSINATURA: '0' }), false);
});

test('com chave publica configurada e fail-closed (com ou sem UPDATE_EXIGIR_ASSINATURA)', () => {
  const ass = a.assinarPacote('u-2', files, migrations, privada);
  const env = { UPDATE_PUBLIC_KEY: par.publica };
  assert.strictEqual(a.conferirAssinatura('u-2', files, migrations, ass, env).ok, true);
  for (const e of [env, { ...env, UPDATE_EXIGIR_ASSINATURA: '1' }]) {
    assert.strictEqual(a.conferirAssinatura('u-2', files, migrations, undefined, e).ok, false);
    assert.strictEqual(a.conferirAssinatura('u-2', files, migrations, 'lixo', e).ok, false);
    assert.strictEqual(a.conferirAssinatura('u-3', files, migrations, ass, e).ok, false);
  }
});
