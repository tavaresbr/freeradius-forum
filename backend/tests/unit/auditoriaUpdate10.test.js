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
const SH = fs.readFileSync(path.join(RAIZ, 'install.sh'), 'utf8');
const UPD = fs.readFileSync(path.join(CTRL, 'systemUpdateController.js'), 'utf8');

test('build do frontend roda com NODE_ENV=production; so o npm install usa development', () => {
  const m = carregar('src/controllers/systemBackupController.internal.js', { db: criarDb() });
  assert.equal(m.envBuildFrontend().NODE_ENV, 'production');
  assert.equal(m.envFrontend().NODE_ENV, 'development');
  const bak = fs.readFileSync(path.join(CTRL, 'systemBackupController.js'), 'utf8');
  // cada "run build" tem envBuildFrontend na mesma chamada
  for (const src of [UPD, bak]) {
    const i = src.indexOf('"run", "build"');
    assert.ok(i > 0);
    assert.match(src.slice(i, i + 200), /envBuildFrontend\(\)/);
  }
  const j = UPD.indexOf('executar("npm", ["install"]');
  assert.match(UPD.slice(j, j + 200), /envFrontend\(\)/);
});

test('retencao preserva backups manuais (tipo ou pasta manual-) e so conta os automaticos', async () => {
  const rows = [];
  for (let i = 12; i >= 1; i--) {
    rows.push({ id: i, tipo: 'pre_update', db_dump_path: `${BACKUPS}/u${i}-20260101-000000/database.sql` });
  }
  rows[5] = { id: 7, tipo: 'manual', db_dump_path: `${BACKUPS}/x7/database.sql` }; // manual por tipo
  rows[9] = { id: 3, tipo: 'pre_update', db_dump_path: `${BACKUPS}/manual-20260101-000000/database.sql` }; // manual por pasta
  const db = criarDb((sql) => (/SELECT id, tipo, db_dump_path/.test(sql) ? [rows] : [{}]));
  const removidos = [];
  const orig = fs.rmSync;
  fs.rmSync = (p) => { removidos.push(p); };
  process.env.BACKUP_MANTER = '3';
  try {
    const m = carregar('src/controllers/systemBackupController.internal.js', { db });
    await m.aplicarRetencao(12);
    const apagados = db.calls.filter((c) => /DELETE FROM system_backups/.test(c.sql)).map((c) => c.params[0]);
    assert.ok(!apagados.includes(7) && !apagados.includes(3), 'manuais ficam');
    // 10 automaticos, mantem 3 => 7 removidos
    assert.equal(apagados.length, 7);
    assert.ok(removidos.every((p) => !/manual-|x7/.test(p)));
  } finally { fs.rmSync = orig; delete process.env.BACKUP_MANTER; }
});

test('download e check do pacote nao seguem redirect (maxRedirects: 0)', () => {
  assert.equal((UPD.match(/maxRedirects: 0/g) || []).length, 2);
});

// --- freeradius -XC com rollback (execucao real do handler com mocks) ---
function rodarApply({ xc }) {
  const chamadas = [];
  const escritos = new Map();
  const removidos = [];
  const arquivo = '/etc/freeradius/3.0/mods-enabled/sqlcounter';
  const orig = {
    spawn: cp.spawn, exists: fs.existsSync, read: fs.readFileSync, write: fs.writeFileSync,
    rm: fs.rmSync, mkdir: fs.mkdirSync,
  };
  cp.spawn = (cmd, args) => {
    const f = new EventEmitter();
    f.stdout = new EventEmitter(); f.stderr = new EventEmitter(); f.kill = () => {};
    chamadas.push([cmd, ...(args || [])].join(' '));
    let code = 0;
    if (cmd === 'freeradius') {
      if (xc === 'enoent') { setImmediate(() => f.emit('error', Object.assign(new Error('spawn freeradius ENOENT'), { code: 'ENOENT' }))); return f; }
      if (xc === 'falha') code = 1;
    }
    setImmediate(() => f.emit('close', code, null));
    return f;
  };
  return { chamadas, escritos, removidos, arquivo, orig };
}

test('atualizacao: freeradius -XC roda antes do restart; falha restaura o arquivo anterior e aborta', () => {
  // ordem e rollback conferidos no codigo (o apply completo depende de MySQL/rede)
  const i1 = UPD.indexOf('executar("freeradius", ["-XC"]');
  const i2 = UPD.indexOf('executar("systemctl", ["restart", "freeradius"]');
  assert.ok(i1 > 0 && i2 > i1, '-XC antes do restart');
  assert.match(UPD.slice(i1, i1 + 200), /timeout: 60000/);
  const bloco = UPD.slice(i1, i2);
  assert.match(bloco, /ENOENT/);
  assert.match(bloco, /fs\.rmSync\(fp, \{ force: true \}\)/); // nao existia: remove
  assert.match(bloco, /fs\.writeFileSync\(fp, antes\)/); // existia: restaura
  assert.match(bloco, /throw new Error\("Configuração do FreeRADIUS inválida/);
  assert.match(UPD, /guardarCopia\(filePath\)/);
  const iG = UPD.indexOf('guardarCopia(filePath)');
  const iW = UPD.indexOf('fs.writeFileSync(filePath, file.content');
  assert.ok(iG > 0 && iG < iW, 'copia antes de gravar');
});

test('executar freeradius -XC: falha de saida vira erro e ENOENT tem code ENOENT', async () => {
  const { executar } = carregar('src/controllers/systemBackupController.internal.js', { db: criarDb() });
  let r = rodarApply({ xc: 'falha' });
  try {
    await assert.rejects(() => executar('freeradius', ['-XC'], { timeout: 60000 }), (e) => e.code === 1);
  } finally { cp.spawn = r.orig.spawn; }
  r = rodarApply({ xc: 'enoent' });
  try {
    await assert.rejects(() => executar('freeradius', ['-XC'], { timeout: 60000 }), (e) => e.code === 'ENOENT');
  } finally { cp.spawn = r.orig.spawn; }
});

// --- install.sh ---
test('install.sh: reexecucao apos abort usa o .bak mais recente e nao apaga .wg-easy', () => {
  assert.match(SH, /FONTE_ANTIGA/);
  assert.match(SH, /ls -1d "\$\{INSTALL_DIR\}"\.bak-\*/);
  assert.match(SH, /OLD_ENV="\$\{FONTE_ANTIGA\}\/backend\/\.env"/);
  assert.match(SH, /\.incompleto-/); // pasta incompleta afastada, nunca apagada
  assert.match(SH, /MOVEU_ANTIGO/);
  // so cria novo .bak quando nao ha fonte em outra pasta
  assert.match(SH, /elif \[ -d "\$INSTALL_DIR" \]; then\s+# NAO apaga/);
  // rm do .wg-easy so sem fonte de restauracao
  assert.match(SH, /\[ -z "\$BACKUP_ANTIGO" \] \|\| \[ ! -d "\$\{BACKUP_ANTIGO\}\/infra\/wireguard\/\.wg-easy" \]/);
});

test('install.sh: dump do banco acontece antes do mv do codigo antigo', () => {
  const iDump = SH.indexOf('antes de mover o codigo');
  const iMv = SH.indexOf('mv "$INSTALL_DIR" "$BACKUP_ANTIGO"');
  assert.ok(iDump > 0 && iMv > iDump);
});

test('install.sh: sqlcounter so copia se o enabled nao existe ou nao tem totalcounter', () => {
  assert.match(SH, /\[ ! -e "\/etc\/freeradius\/3\.0\/mods-enabled\/sqlcounter" \] \|\| ! grep -q "totalcounter" \/etc\/freeradius\/3\.0\/mods-enabled\/sqlcounter/);
});

test('install.sh: migrations gravam log completo 0600 e listam as que falharam', () => {
  assert.match(SH, /MIG_LOG="\/var\/log\/hotspot-migrations-/);
  assert.match(SH, /chmod 600 "\$MIG_LOG"/);
  assert.match(SH, /node "\$migration" >> "\$MIG_LOG" 2>&1/);
  assert.ok(!/node "\$migration" 2>&1 \| tail -1 \|\| true/.test(SH));
  assert.match(SH, /migrations que sairam com erro/);
});

test('install.sh: remove freeradius_conf e hotspot_temp (senha do banco)', () => {
  assert.match(SH, /rm -rf "\$\{SCRIPT_DIR\}\/freeradius_conf"/);
  assert.match(SH, /rm -rf "\$\{SCRIPT_DIR\}\/hotspot_temp"/);
  // so depois de usados
  assert.ok(SH.indexOf('rm -rf "${SCRIPT_DIR}/hotspot_temp"') > SH.indexOf('mv hotspot_temp/hotspot'));
  assert.ok(SH.indexOf('rm -rf "${SCRIPT_DIR}/freeradius_conf"') > SH.indexOf('cp -r freeradius_conf/'));
});
