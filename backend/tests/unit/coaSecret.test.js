// enviarCoA: o secret do NAS nao pode aparecer no argv do radclient (visivel em ps); vai por arquivo 0600 apagado no fim.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const cp = require('node:child_process');
const { criarDb, carregar } = require('../helpers/mocks');

function comFake(fn, corpo) {
  const orig = cp.execFile;
  cp.execFile = fn;
  try { return corpo(); } finally { cp.execFile = orig; }
}

test('secret via -S arquivo (0600), fora do argv, arquivo apagado ao terminar', async () => {
  let capturado = null;
  const fake = (cmd, args, opts, cb) => {
    const i = args.indexOf('-S');
    capturado = { cmd, args, arquivo: args[i + 1], conteudo: fs.readFileSync(args[i + 1], 'utf8'), modo: fs.statSync(args[i + 1]).mode & 0o777 };
    setImmediate(() => cb(null, 'Received CoA-ACK Id 1', ''));
    return { stdin: { write() {}, end() {} } };
  };
  const r = await comFake(fake, () => carregar('src/utils/coa.js', { db: criarDb() }).enviarCoA({ nasip: '10.0.0.1', secret: 'segredo-do-nas', attrs: { 'User-Name': 'u' } }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(capturado.cmd, 'radclient');
  assert.ok(!capturado.args.some((a) => a.includes('segredo-do-nas')));
  assert.deepStrictEqual(capturado.args.filter((a) => a !== capturado.arquivo), ['-x', '-S', '10.0.0.1:3799', 'coa']);
  assert.strictEqual(capturado.conteudo.trim(), 'segredo-do-nas');
  assert.strictEqual(capturado.modo, 0o600);
  assert.strictEqual(fs.existsSync(capturado.arquivo), false);
});

test('erro do radclient tambem apaga o arquivo e nao vaza o secret', async () => {
  let arquivo;
  const fake = (cmd, args, opts, cb) => {
    arquivo = args[args.indexOf('-S') + 1];
    setImmediate(() => cb(new Error('Command failed: radclient ... segredo-do-nas')));
    return { stdin: { write() {}, end() {} } };
  };
  const r = await comFake(fake, () => carregar('src/utils/coa.js', { db: criarDb() }).enviarCoA({ nasip: '10.0.0.1', secret: 'segredo-do-nas', codigo: 'disconnect', attrs: { 'User-Name': 'u' } }));
  assert.strictEqual(r.ok, false);
  assert.ok(!JSON.stringify(r).includes('segredo-do-nas'));
  assert.strictEqual(fs.existsSync(arquivo), false);
});

test('secret com quebra de linha e recusado antes de executar', async () => {
  let chamou = false;
  const r = await comFake(() => { chamou = true; }, () => carregar('src/utils/coa.js', { db: criarDb() }).enviarCoA({ nasip: '10.0.0.1', secret: 'a\nb', attrs: { 'User-Name': 'u' } }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(chamou, false);
});
