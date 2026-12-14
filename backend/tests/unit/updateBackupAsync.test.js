const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const cp = require('node:child_process');
const { criarDb, carregar, criarRes, criarReq } = require('../helpers/mocks');

process.env.JWT_SECRET = 'segredo-de-teste';
const BACKUPS = '/var/www/hotspot/backups';

// spawn falso: comportamento por comando ('ok' | 'trava'); registra chamadas.
function fakeSpawn(modo = () => 'ok') {
  const chamadas = [];
  const orig = cp.spawn;
  cp.spawn = (cmd, args, opts) => {
    const f = new EventEmitter();
    f.stdout = new EventEmitter(); f.stderr = new EventEmitter();
    f.kill = () => setImmediate(() => f.emit('close', null, 'SIGKILL'));
    chamadas.push({ cmd, args, opts });
    if (modo(cmd, args) === 'ok') setImmediate(() => f.emit('close', 0, null));
    return f;
  };
  return { chamadas, restaurar: () => { cp.spawn = orig; } };
}

function fakeFs() {
  const mk = [], ch = [];
  const o = { mkdirSync: fs.mkdirSync, chmodSync: fs.chmodSync, existsSync: fs.existsSync, openSync: fs.openSync, closeSync: fs.closeSync };
  const existentes = new Set();
  fs.mkdirSync = (p, opts) => {
    mk.push({ p, opts });
    if (opts && opts.recursive) return;
    if (existentes.has(p)) { const e = new Error('x'); e.code = 'EEXIST'; throw e; }
    existentes.add(p);
  };
  fs.chmodSync = (p, m) => { ch.push({ p, m }); };
  fs.existsSync = () => true;
  return { mk, ch, existentes, restaurar: () => Object.assign(fs, o) };
}

function internal() {
  const db = criarDb(() => [{ insertId: 7 }]);
  return carregar('src/controllers/systemBackupController.internal.js', { db });
}

test('executar: comando que expira vira erro ETIMEDOUT e e morto', async () => {
  const sp = fakeSpawn(() => 'trava');
  try {
    const { executar } = internal();
    await assert.rejects(() => executar('npm', ['install'], { timeout: 20 }), (e) => e.code === 'ETIMEDOUT' && /tempo limite/.test(e.message));
  } finally { sp.restaurar(); }
});

test('backup: diretorio novo a cada execucao, 0700 no dir e 0600 nos arquivos, umask 077 nos filhos', async () => {
  const sp = fakeSpawn(); const f = fakeFs();
  try {
    const { criarBackupInterno } = internal();
    const a = await criarBackupInterno('upd1', 'pre_update');
    f.existentes.add(a.backupDir); // ja existe: um retry no mesmo segundo nao pode reaproveitar
    const b = await criarBackupInterno('upd1', 'pre_update');
    assert.notEqual(a.backupDir, b.backupDir);
    assert.notEqual(a.backupDir, `${BACKUPS}/upd1`);
    const dirs = f.mk.filter((m) => !(m.opts && m.opts.recursive));
    assert.ok(dirs.every((m) => m.opts.mode === 0o700));
    assert.ok(f.ch.some((c) => c.p === a.dbDumpPath && c.m === 0o600));
    assert.ok(f.ch.some((c) => c.p === a.filesZipPath && c.m === 0o600));
    assert.ok(f.ch.some((c) => c.p === a.backupDir && c.m === 0o700));
    assert.ok(sp.chamadas.every((c) => c.cmd === 'sh' && /umask 077/.test(c.args[1])));
  } finally { f.restaurar(); sp.restaurar(); }
});

test('apply: segundo apply simultaneo responde 409 e a trava e liberada depois', async () => {
  process.env.UPDATE_SERVER_URL = 'https://mestre.exemplo';
  let liberar;
  const db = criarDb();
  const c = carregar('src/controllers/systemUpdateController.js', {
    db,
    extras: {
      'src/controllers/systemBackupController.internal.js': {
        criarBackupInterno: () => new Promise((r) => { liberar = r; }),
        executar: async () => ({}),
      },
      'node_modules/axios/index.js': { post: async () => { throw new Error('sem rede (teste)'); } },
    },
  });
  const r1 = criarRes();
  const p1 = c.aplicarAtualizacao(criarReq({ body: { email: 'a@b.c', update_id: 'u1' } }), r1);
  await new Promise((r) => setImmediate(r));
  const r2 = criarRes();
  await c.aplicarAtualizacao(criarReq({ body: { email: 'a@b.c', update_id: 'u2' } }), r2);
  assert.equal(r2.statusCode, 409);
  liberar(); // backup termina; o download falha (sem rede) e o apply 1 responde 500
  await p1;
  const r3 = criarRes();
  const p3 = c.aplicarAtualizacao(criarReq({ body: { email: 'a@b.c', update_id: 'u3' } }), r3);
  await new Promise((r) => setImmediate(r));
  assert.notEqual(r3.statusCode, 409); // trava liberada (finally)
  liberar(); await p3;
});

test('restore: segundo restore simultaneo = 409 e timeout vira 500 com mensagem clara', async () => {
  let destravar;
  const db = criarDb((sql) => {
    if (/FROM system_backups WHERE id/i.test(sql)) return [[{ id: 1, db_dump_path: `${BACKUPS}/b1/database.sql`, files_zip_path: `${BACKUPS}/b1/files.tar.gz` }]];
  });
  const origEx = fs.existsSync; fs.existsSync = () => true;
  try {
    const c = carregar('src/controllers/systemBackupController.js', {
      db,
      extras: {
        'src/utils/donoPlataforma.js': { ehDonoPlataforma: async () => true, limparCacheDono() {} },
        'src/controllers/systemBackupController.internal.js': {
          criarBackupInterno: async () => ({}),
          executar: () => new Promise((_, rej) => { destravar = () => rej(Object.assign(new Error('mysql excedeu'), { code: 'ETIMEDOUT' })); }),
        },
      },
    });
    const r1 = criarRes();
    const p1 = c.restaurarBackup(criarReq({ params: { id: '1' } }), r1);
    await new Promise((r) => setImmediate(r));
    const r2 = criarRes();
    await c.restaurarBackup(criarReq({ params: { id: '1' } }), r2);
    assert.equal(r2.statusCode, 409);
    destravar(); await p1;
    assert.equal(r1.statusCode, 500);
    assert.match(r1.body.message, /tempo limite/);
  } finally { fs.existsSync = origEx; }
});
