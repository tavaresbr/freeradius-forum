const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { carregar, criarDb, criarRes, criarReq } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '../../..');
const lerFonte = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ─── db falso em memoria para plataforma_configs ───
function dbConfigs() {
  const store = {};
  const db = criarDb(async (sql, params) => {
    if (sql.startsWith('SELECT config_json FROM plataforma_configs')) {
      return [store[params[0]] !== undefined ? [{ config_json: store[params[0]] }] : []];
    }
    if (sql.startsWith('INSERT INTO plataforma_configs')) { store[params[0]] = params[1]; return [{}]; }
  });
  return { db, store };
}
function carregarAutorizados() {
  const { db, store } = dbConfigs();
  const mod = carregar('src/utils/updateAutorizados.js', { db });
  return { mod, store, db };
}

test('autorizados: criar devolve chave uma vez; listar nao expoe hash nem chave', async () => {
  const { mod, store } = carregarAutorizados();
  const novo = await mod.criar({ nome: 'Aluno 1', email: 'Aluno@Exemplo.com' });
  assert.match(novo.chave, /^[0-9a-f]{64}$/);
  assert.strictEqual(novo.email, 'aluno@exemplo.com');
  assert.strictEqual(novo.id, 1);
  const lista = await mod.listar();
  assert.strictEqual(lista.length, 1);
  assert.strictEqual(lista[0].chave, undefined);
  assert.strictEqual(lista[0].chave_hash, undefined);
  assert.ok(!store.update_autorizados.includes(novo.chave), 'chave em texto nao e gravada');
});

test('autorizados: validar ok / chave errada / inativo / e-mail inexistente / tipos invalidos', async () => {
  const { mod } = carregarAutorizados();
  const a = await mod.criar({ nome: 'A', email: 'a@x.com' });
  assert.deepStrictEqual(await mod.validar('A@x.com', a.chave), { valid: true });
  assert.deepStrictEqual(await mod.validar('a@x.com', 'errada'), { valid: false });
  assert.deepStrictEqual(await mod.validar('b@x.com', a.chave), { valid: false });
  assert.deepStrictEqual(await mod.validar(undefined, a.chave), { valid: false });
  assert.deepStrictEqual(await mod.validar('a@x.com', 123), { valid: false });
  await mod.atualizar(a.id, { ativo: false });
  assert.deepStrictEqual(await mod.validar('a@x.com', a.chave), { valid: false });
  await mod.atualizar(a.id, { ativo: true });
  assert.deepStrictEqual(await mod.validar('a@x.com', a.chave), { valid: true });
  const [item] = await mod.listar();
  assert.ok(item.ultimo_acesso_em);
});

test('autorizados: e-mail duplicado 409, validacoes 400, nova chave invalida a antiga, remover', async () => {
  const { mod } = carregarAutorizados();
  const a = await mod.criar({ nome: 'A', email: 'a@x.com' });
  await assert.rejects(mod.criar({ nome: 'B', email: 'A@x.com' }), (e) => e.status === 409);
  await assert.rejects(mod.criar({ nome: '', email: 'b@x.com' }), (e) => e.status === 400);
  await assert.rejects(mod.criar({ nome: 'x'.repeat(81), email: 'b@x.com' }), (e) => e.status === 400);
  await assert.rejects(mod.criar({ nome: 'B', email: 'sem-arroba' }), (e) => e.status === 400);
  const { chave } = await mod.novaChave(a.id);
  assert.notStrictEqual(chave, a.chave);
  assert.strictEqual((await mod.validar('a@x.com', a.chave)).valid, false);
  assert.strictEqual((await mod.validar('a@x.com', chave)).valid, true);
  await assert.rejects(mod.novaChave(999), (e) => e.status === 404);
  await mod.remover(a.id);
  assert.strictEqual((await mod.listar()).length, 0);
  await assert.rejects(mod.remover(a.id), (e) => e.status === 404);
});

test('autorizados: criacoes concorrentes nao perdem alteracao; erro de banco em validar = invalido', async () => {
  const { mod } = carregarAutorizados();
  await Promise.all([1, 2, 3, 4, 5].map((i) => mod.criar({ nome: 'N' + i, email: `n${i}@x.com` })));
  const lista = await mod.listar();
  assert.strictEqual(lista.length, 5);
  assert.strictEqual(new Set(lista.map((x) => x.id)).size, 5);
  const quebrado = carregar('src/utils/updateAutorizados.js', { db: criarDb(async () => { throw new Error('boom'); }) });
  assert.deepStrictEqual(await quebrado.validar('a@x.com', 'k'), { valid: false });
});

// ─── rotas de verificacao/download ───
function carregarCheck({ valido, handler }) {
  const db = criarDb(handler || (async () => [[]]));
  const rota = carregar('src/routes/updateCheckRoutes.js', {
    db,
    extras: {
      'src/utils/updateAutorizados.js': { validar: async () => ({ valid: valido }) },
      'src/utils/schemaCache.js': { temColuna: async () => false },
    },
  });
  const find = (metodo, p) => rota.stack.find((l) => l.route && l.route.path === p && l.route.methods[metodo]).route.stack[0].handle;
  return { db, check: find('post', '/check'), download: find('post', '/download/:updateId') };
}

test('/check e /download recusam sem chave (400) e nao autorizado com a mesma mensagem', async () => {
  const { check, download } = carregarCheck({ valido: false });
  let res = criarRes();
  await check(criarReq({ body: { email: 'a@x.com' } }), res);
  assert.strictEqual(res.statusCode, 400);
  res = criarRes();
  await check(criarReq({ body: { email: { $ne: 1 }, chave: 'k' } }), res);
  assert.strictEqual(res.statusCode, 400);
  res = criarRes();
  await check(criarReq({ body: { email: 'a@x.com', chave: 'errada' } }), res);
  assert.deepStrictEqual(res.body, { authorized: false, message: 'Servidor não autorizado.' });
  res = criarRes();
  await download(criarReq({ params: { updateId: '2026-12-01-001' }, body: { email: 'a@x.com' } }), res);
  assert.strictEqual(res.statusCode, 400);
  res = criarRes();
  await download(criarReq({ params: { updateId: '2026-12-01-001' }, body: { email: 'a@x.com', chave: 'errada' } }), res);
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(res.body.message, 'Servidor não autorizado.');
  res = criarRes();
  await download(criarReq({ params: { updateId: '../x' }, body: { email: 'a@x.com', chave: 'k' } }), res);
  assert.strictEqual(res.statusCode, 400);
});

test('/download autorizado nao seleciona encoding quando a coluna nao existe', async () => {
  const { download, db } = carregarCheck({
    valido: true,
    handler: async (sql) => {
      if (sql.includes('FROM updates WHERE id')) return [[{ id: '2026-12-01-001', descricao: 'd' }]];
      if (sql.includes('FROM update_files')) return [[{ path: 'a.js', content: 'x', action: 'update' }]];
      return [[]];
    },
  });
  const res = criarRes();
  await download(criarReq({ params: { updateId: '2026-12-01-001' }, body: { email: 'a@x.com', chave: 'k' } }), res);
  assert.strictEqual(res.statusCode, 200);
  const q = db.calls.find((c) => c.sql.includes('FROM update_files'));
  assert.ok(!/encoding/.test(q.sql));
});

// ─── criarUpdate ───
function carregarCriar({ temEncoding = true, snapshots = [], scan }) {
  const inserts = [];
  const conn = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    execute: async (sql, params) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      inserts.push({ sql: s, params });
      if (s.startsWith('SELECT id FROM updates')) return [[]];
      return [{}];
    },
  };
  const db = criarDb(async (sql) => {
    if (sql.includes('FROM file_snapshots')) return [snapshots.map((p) => ({ file_path: p }))];
    return [[]];
  });
  db.getConnection = async () => conn;
  const mod = carregar('src/controllers/updatePublishController.js', {
    db, extras: { 'src/utils/schemaCache.js': { temColuna: async () => temEncoding } },
  });
  return { mod, inserts };
}

test('criarUpdate: recusa caminho fora do scan, sem gravar nada', async () => {
  const { mod, inserts } = carregarCriar({});
  for (const p of ['../x', 'backend/.env', '../../etc/passwd', '/etc/passwd', 'backend/src/nao-existe-xyz.js']) {
    const res = criarRes();
    await mod.criarUpdate(criarReq({ body: { descricao: 'd', files: [{ path: p, action: 'update' }] } }), res);
    assert.strictEqual(res.statusCode, 400, p);
    assert.strictEqual(res.body.message, 'Arquivo invalido na lista.');
  }
  assert.strictEqual(inserts.length, 0);
});

test('criarUpdate: action invalida, delete fora do baseline, descricao e limites', async () => {
  const { mod, inserts } = carregarCriar({ snapshots: ['backend/src/antigo.js'] });
  const tenta = async (body) => { const r = criarRes(); await mod.criarUpdate(criarReq({ body }), r); return r; };
  assert.strictEqual((await tenta({ descricao: 'd', files: [{ path: 'backend/server.js', action: 'write' }] })).statusCode, 400);
  assert.strictEqual((await tenta({ descricao: 'd', files: [{ path: '../x', action: 'delete' }] })).statusCode, 400);
  assert.strictEqual((await tenta({ descricao: '' })).statusCode, 400);
  assert.strictEqual((await tenta({ descricao: 'x'.repeat(501) })).statusCode, 400);
  assert.strictEqual((await tenta({ descricao: 'd', changelog: 'x'.repeat(5001) })).statusCode, 400);
  assert.strictEqual((await tenta({ descricao: 'd', migrations: Array(51).fill('SELECT 1') })).statusCode, 400);
  assert.strictEqual((await tenta({ descricao: 'd', migrations: ['x'.repeat(200001)] })).statusCode, 400);
  assert.strictEqual((await tenta({ descricao: 'd', migrations: [{ sql: 5 }] })).statusCode, 400);
  assert.strictEqual(inserts.length, 0);
  const ok = await tenta({ descricao: 'd', files: [{ path: 'backend/src/antigo.js', action: 'delete' }], migrations: ['SELECT 1', ' '] });
  assert.strictEqual(ok.statusCode, 200);
  assert.match(ok.body.id, /^\d{4}-\d{2}-\d{2}-\d{3}$/);
  const mig = inserts.filter((i) => i.sql.startsWith('INSERT INTO update_migrations'));
  assert.strictEqual(mig.length, 1);
});

test('criarUpdate: arquivo do scan e aceito; binario vira base64', async () => {
  const dir = path.join(ROOT, 'frontend', 'src');
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, `__teste_bin_${process.pid}.png`);
  const txt = path.join(dir, `__teste_txt_${process.pid}.js`);
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  fs.writeFileSync(bin, bytes);
  fs.writeFileSync(txt, 'const a = 1;\n');
  try {
    const relBin = path.relative(ROOT, bin), relTxt = path.relative(ROOT, txt);
    // com coluna encoding
    let { mod, inserts } = carregarCriar({ temEncoding: true });
    let res = criarRes();
    await mod.criarUpdate(criarReq({ body: { descricao: 'd', files: [{ path: relBin, action: 'create' }, { path: relTxt, action: 'update' }] } }), res);
    assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));
    const ins = inserts.filter((i) => i.sql.startsWith('INSERT INTO update_files'));
    const b = ins.find((i) => i.params[1] === relBin);
    const t = ins.find((i) => i.params[1] === relTxt);
    assert.strictEqual(b.params[4], 'base64');
    assert.strictEqual(b.params[3], bytes.toString('base64'));
    assert.strictEqual(t.params[4], 'utf8');
    assert.strictEqual(t.params[3], 'const a = 1;\n');
    // sem a coluna: binario recusado (400 citando 083), texto segue
    ({ mod, inserts } = carregarCriar({ temEncoding: false }));
    res = criarRes();
    await mod.criarUpdate(criarReq({ body: { descricao: 'd', files: [{ path: relBin, action: 'create' }] } }), res);
    assert.strictEqual(res.statusCode, 400);
    assert.match(res.body.message, /083/);
    assert.strictEqual(inserts.length, 0);
    res = criarRes();
    await mod.criarUpdate(criarReq({ body: { descricao: 'd', files: [{ path: relTxt, action: 'update' }] } }), res);
    assert.strictEqual(res.statusCode, 200);
    const semEnc = inserts.find((i) => i.sql.startsWith('INSERT INTO update_files'));
    assert.ok(!/encoding/.test(semEnc.sql));
  } finally {
    fs.rmSync(bin, { force: true }); fs.rmSync(txt, { force: true });
  }
});

test('erros: tabela ausente = 503 com instrucao; nunca devolve err.message', async () => {
  const db = criarDb(async () => { const e = new Error("Table 'x' doesn't exist"); e.code = 'ER_NO_SUCH_TABLE'; throw e; });
  const mod = carregar('src/controllers/updatePublishController.js', { db, extras: { 'src/utils/schemaCache.js': { temColuna: async () => true } } });
  let res = criarRes();
  await mod.listarUpdates(criarReq(), res);
  assert.strictEqual(res.statusCode, 503);
  assert.match(res.body.message, /010_update_publish\.js/);
  assert.match(res.body.message, /014_schema_snapshots\.js/);
  const db2 = criarDb(async () => { throw new Error('segredo-interno'); });
  const mod2 = carregar('src/controllers/updatePublishController.js', { db: db2, extras: { 'src/utils/schemaCache.js': { temColuna: async () => true } } });
  res = criarRes();
  await mod2.listarUpdates(criarReq(), res);
  assert.strictEqual(res.statusCode, 500);
  assert.ok(!JSON.stringify(res.body).includes('segredo-interno'));
  res = criarRes();
  await mod2.obterUpdate(criarReq({ params: { id: 'abc' } }), res);
  assert.strictEqual(res.statusCode, 400);
});

test('obterUpdate nao seleciona file_content (so tamanho)', async () => {
  const db = criarDb(async (sql) => {
    if (sql.startsWith('SELECT * FROM updates')) return [[{ id: '2026-12-01-001' }]];
    return [[]];
  });
  const mod = carregar('src/controllers/updatePublishController.js', { db, extras: { 'src/utils/schemaCache.js': { temColuna: async () => true } } });
  const res = criarRes();
  await mod.obterUpdate(criarReq({ params: { id: '2026-12-01-001' } }), res);
  const q = db.calls.find((c) => c.sql.includes('FROM update_files'));
  assert.ok(/CHAR_LENGTH\(file_content\) AS tamanho/.test(q.sql));
  assert.ok(!/SELECT [^F]*file_content,/.test(q.sql));
});

test('status: nunca devolve valor de chave', async () => {
  const db = criarDb(async (sql) => {
    if (sql.includes('INFORMATION_SCHEMA.TABLES')) return [['updates', 'update_files', 'update_migrations', 'file_snapshots', 'schema_snapshots'].map((t) => ({ TABLE_NAME: t }))];
    if (sql.includes('COUNT(*)')) return [[{ c: 2 }]];
    return [[]];
  });
  const mod = carregar('src/controllers/updatePublishController.js', { db, extras: { 'src/utils/schemaCache.js': { temColuna: async () => true } } });
  const res = criarRes();
  await mod.statusPublicacao(criarReq(), res);
  assert.deepStrictEqual(Object.keys(res.body).sort(), ['assinatura_configurada', 'chave_publica_configurada', 'has_schema_snapshot', 'has_snapshot', 'tabelas_ok']);
  assert.strictEqual(res.body.tabelas_ok, true);
  assert.strictEqual(res.body.has_snapshot, true);
  for (const v of Object.values(res.body)) assert.strictEqual(typeof v, 'boolean');
});

// ─── texto dos arquivos ───
test('rotas de publicacao exigem dono da plataforma e fixas vem antes de /:id', () => {
  const src = lerFonte('backend/src/routes/updatePublishRoutes.js');
  assert.match(src, /router\.use\(auth, authorize\('super_admin'\), exigeDonoPlataforma\)/);
  const pos = (t) => src.indexOf(t);
  assert.ok(pos("'/status'") < pos("'/:id'"));
  assert.ok(pos("'/autorizados'") < pos("'/:id'"));
  assert.ok(pos("'/snapshot'") < pos("'/:id'"));
  assert.ok(pos("'/detect-changes'") < pos("'/:id'"));
  assert.ok(pos("'/create'") < pos("'/:id'"));
  for (const r of ["'/autorizados/:aid/nova-chave'", "'/autorizados/:aid'"]) assert.ok(src.includes(r), r);
});

test('lado aluno envia a chave de acesso nas duas chamadas ao mestre', () => {
  const src = lerFonte('backend/src/controllers/systemUpdateController.js');
  assert.strictEqual((src.match(/chave: process\.env\.UPDATE_ACCESS_KEY \|\| undefined/g) || []).length, 2);
});

test('auditoria classifica publicar, excluir e autorizados', () => {
  const { classificar } = require('../../src/utils/auditoria');
  assert.strictEqual(classificar('POST', '/api/update-publish/create').acao, 'atualizacao.publicar');
  assert.strictEqual(classificar('DELETE', '/api/update-publish/2026-12-01-001').acao, 'atualizacao.excluir');
  assert.strictEqual(classificar('POST', '/api/update-publish/autorizados').acao, 'atualizacao.autorizado');
  assert.strictEqual(classificar('PUT', '/api/update-publish/autorizados/3').acao, 'atualizacao.autorizado');
  assert.strictEqual(classificar('POST', '/api/update-publish/autorizados/3/nova-chave').id, '3');
  assert.strictEqual(classificar('DELETE', '/api/update-publish/autorizados/3').acao, 'atualizacao.autorizado');
  assert.strictEqual(classificar('GET', '/api/update-publish/status'), null);
});

test('migration 083 existe, e idempotente e so age com update_files', () => {
  const src = lerFonte('backend/migrations/083_update_files_encoding.js');
  assert.match(src, /INFORMATION_SCHEMA\.TABLES/);
  assert.match(src, /ADD COLUMN encoding VARCHAR\(10\) NOT NULL DEFAULT 'utf8'/);
});
