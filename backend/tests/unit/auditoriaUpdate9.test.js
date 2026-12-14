const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const cp = require('node:child_process');
const { criarDb, carregar } = require('../helpers/mocks');

process.env.JWT_SECRET = 'segredo-de-teste';
const BACKUPS = '/var/www/hotspot/backups';
const RAIZ = path.join(__dirname, '..', '..', '..');
const CTRL = path.join(__dirname, '..', '..', 'src', 'controllers');

// spawn falso: modo(cmd, args) => codigo de saida (0 ok)
function fakeSpawn(modo = () => 0) {
  const chamadas = [];
  const orig = cp.spawn;
  cp.spawn = (cmd, args, opts) => {
    const f = new EventEmitter();
    f.stdout = new EventEmitter(); f.stderr = new EventEmitter();
    f.kill = () => {};
    f.pid = undefined;
    chamadas.push({ cmd, args, opts });
    const code = modo(cmd, args);
    setImmediate(() => f.emit('close', code, null));
    return f;
  };
  return { chamadas, restaurar: () => { cp.spawn = orig; } };
}

function internal(db) {
  return carregar('src/controllers/systemBackupController.internal.js', { db: db || criarDb(() => [{ insertId: 7 }]) });
}

test('envFrontend (npm install) usa development; envBuildFrontend (build) usa production', () => {
  const { envFrontend, envBuildFrontend } = internal();
  const antes = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(envFrontend().NODE_ENV, 'development');
    assert.equal(envBuildFrontend().NODE_ENV, 'production');
    assert.equal(process.env.NODE_ENV, 'production');
  } finally { if (antes === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = antes; }
});

test('npm install do frontend usa envFrontend, o build usa envBuildFrontend; backend em producao', () => {
  const upd = fs.readFileSync(path.join(CTRL, 'systemUpdateController.js'), 'utf8');
  const bak = fs.readFileSync(path.join(CTRL, 'systemBackupController.js'), 'utf8');
  assert.equal((upd.match(/env: envFrontend\(\)/g) || []).length, 1);
  assert.equal((upd.match(/env: envBuildFrontend\(\)/g) || []).length, 1);
  assert.equal((bak.match(/env: envBuildFrontend\(\)/g) || []).length, 1);
  assert.ok(!/env: envFrontend\(\)/.test(bak));
  const trecho = upd.slice(upd.indexOf('"install", "--production"'), upd.indexOf('npm_backend", "ok"'));
  assert.ok(!/envFrontend/.test(trecho));
  assert.ok(!/pm2", \["restart", "all"\]/.test(upd) && !/pm2", \["restart", "all"\]/.test(bak));
});

test('PM2: reinicia so o app do hotspot (PM2_APP_NAME, padrao hotspot-api) e cai para "all" se falhar', async () => {
  delete process.env.PM2_APP_NAME;
  let m = internal();
  assert.equal(m.nomeAppPm2(), 'hotspot-api');
  process.env.PM2_APP_NAME = 'meu-app';
  assert.equal(internal().nomeAppPm2(), 'meu-app');
  process.env.PM2_APP_NAME = 'x; rm -rf /';
  assert.equal(internal().nomeAppPm2(), 'hotspot-api'); // nome invalido => padrao
  process.env.PM2_APP_NAME = 'meu-app';

  let sp = fakeSpawn();
  try {
    await internal().reiniciarApp();
    assert.deepEqual(sp.chamadas.map((c) => [c.cmd, ...c.args]), [['pm2', 'restart', 'meu-app']]);
  } finally { sp.restaurar(); }

  sp = fakeSpawn((cmd, args) => (args.includes('meu-app') ? 1 : 0));
  try {
    await internal().reiniciarApp();
    assert.deepEqual(sp.chamadas.map((c) => c.args.join(' ')), ['restart meu-app', 'restart all']);
  } finally { sp.restaurar(); delete process.env.PM2_APP_NAME; }
});

test('trava de apply/restore expira sozinha depois de terminada', async () => {
  const m = internal();
  assert.equal(m.tomarTrava('apply').ok, true);
  assert.equal(m.tomarTrava('apply').ok, false);
  assert.equal(m.TRAVA_EXPIRA_MS, 15 * 60 * 1000);
  m.liberarTravaApos('apply', 20);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(m.travaEmAndamento(), null);
  assert.equal(m.tomarTrava('restore').ok, true);
  // expiracao de uma trava antiga nao solta a trava de outra operacao
  m.liberarTravaApos('apply', 20);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(m.travaEmAndamento(), 'restore');
  m.liberarTrava('restore');
});

test('mysqldump com --single-transaction e --quick', async () => {
  const sp = fakeSpawn();
  const o = { mkdirSync: fs.mkdirSync, chmodSync: fs.chmodSync, existsSync: fs.existsSync };
  fs.mkdirSync = () => {}; fs.chmodSync = () => {}; fs.existsSync = () => true;
  try {
    await internal().criarBackupInterno('u1', 'pre_update');
    const dump = sp.chamadas.find((c) => c.args.includes('mysqldump'));
    assert.ok(dump.args.includes('--single-transaction'));
    assert.ok(dump.args.includes('--quick'));
  } finally { Object.assign(fs, o); sp.restaurar(); }
});

test('retencao: mantem os N mais recentes, nunca o novo, nunca fora da pasta de backups', async () => {
  const rows = [];
  for (let i = 12; i >= 1; i--) rows.push({ id: i, db_dump_path: `${BACKUPS}/b${i}/database.sql` });
  rows[11] = { id: 1, db_dump_path: '/etc/passwd-dir/database.sql' }; // fora da pasta
  const db = criarDb((sql) => (/SELECT id, (tipo, )?db_dump_path/.test(sql) ? [rows] : [{}]));
  const removidos = [];
  const orig = fs.rmSync;
  fs.rmSync = (p) => { removidos.push(p); };
  delete process.env.BACKUP_MANTER;
  try {
    const m = internal(db);
    assert.equal(m.backupsParaManter(), 10);
    process.env.BACKUP_MANTER = '1';
    assert.equal(m.backupsParaManter(), 3); // minimo 3
    process.env.BACKUP_MANTER = '3';
    await m.aplicarRetencao(12);
    const apagadosDb = db.calls.filter((c) => /DELETE FROM system_backups/.test(c.sql)).map((c) => c.params[0]);
    assert.deepEqual(apagadosDb.sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8, 9]); // 1 (fora da pasta) fica
    assert.ok(removidos.every((p) => p.startsWith(BACKUPS + '/')));
    assert.equal(removidos.length, 8);
    assert.ok(!apagadosDb.includes(12));
    // idNovo antigo na lista: nunca e apagado
    removidos.length = 0; db.calls.length = 0;
    await m.aplicarRetencao(2);
    const de = db.calls.filter((c) => /DELETE FROM system_backups/.test(c.sql)).map((c) => c.params[0]);
    assert.ok(!de.includes(2));
  } finally { fs.rmSync = orig; delete process.env.BACKUP_MANTER; }
});

test('sqlcounter totalcounter: so conta desde liberado_em, em uma linha, aspas balanceadas', () => {
  const txt = fs.readFileSync(path.join(RAIZ, 'external:/etc/freeradius/3.0/mods-enabled/sqlcounter'), 'utf8');
  const bloco = txt.slice(txt.indexOf('sqlcounter totalcounter'));
  const linhas = bloco.split('\n').filter((l) => /^\s*query\s*=/.test(l));
  assert.equal(linhas.length, 1);
  const q = linhas[0];
  assert.match(q, /liberado_em/);
  assert.match(q, /radius_users/);
  assert.match(q, /IFNULL\(\(SELECT MAX\(liberado_em\)/);
  assert.match(q, /acctstarttime >= /);
  const corpo = q.slice(q.indexOf('"') + 1, q.lastIndexOf('"'));
  assert.ok(!corpo.includes('"'));
  assert.equal((q.match(/"/g) || []).length, 2);
  assert.equal((corpo.match(/'/g) || []).length % 2, 0);
  assert.equal((corpo.match(/\(/g) || []).length, (corpo.match(/\)/g) || []).length);
  // o bloco dailycounter legado nao mudou
  assert.match(txt, /AND DATE\(acctstarttime\) = CURDATE\(\)"/);
});

test('install.sh: dump antes de reinstalar, VPN preservada, sem rm incondicional do .wg-easy', () => {
  const sh = fs.readFileSync(path.join(RAIZ, 'install.sh'), 'utf8');
  assert.match(sh, /BANCO_EXISTENTE/);
  assert.match(sh, /mysqldump .*--single-transaction --quick/);
  assert.match(sh, /"\$BANCO_EXISTENTE" = "0" \] && \[ -f "\/var\/www\/hotspot\/backend\/jobs\/estrutura\.sql"/);
  assert.match(sh, /if \[ "\$WG_RESTAURADO" != "1" \][^\n]*; then\s+rm -rf \/var\/www\/hotspot\/infra\/wireguard\/\.wg-easy/);
  assert.ok(!/-d "\{"password/.test(sh) && !/-d "\{\\"password/.test(sh));
  assert.match(sh, /-d @-/);
  assert.match(sh, /umask 077\nMODE_LABEL/);
});
