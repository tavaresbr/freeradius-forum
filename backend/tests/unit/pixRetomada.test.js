// Volta do app do banco: o servidor devolve o MESMO PIX (ou o pagamento ja aprovado) em vez de gerar outro.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '..', '..');
const MAC = 'aa:bb:cc:dd:ee:ff';
const PLANO = { id: 9, empresa_id: 5, nome: 'Plano 3 horas', valor: 500, duracao_minutos: 180, mikrotik_id: 3 };
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };

function montar({ retomavel = null, colunaExiste = true } = {}) {
  const db = criarDb(async (sql) => {
    if (/FROM planos WHERE id/.test(sql)) return [[PLANO]];
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: { access_token: 'APP_USR-x', public_key: 'APP_USR-p' } }]];
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [[{ n: colunaExiste ? 1 : 0 }]];
    if (/SELECT id, status, mp_pagamento_id, pix_copia_cola, pix_qr FROM pagamentos/.test(sql)) return [retomavel ? [retomavel] : []];
    if (/INSERT INTO pagamentos/.test(sql)) throw new Error('parou aqui (sem rede)');
    return undefined;
  });
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k];
  return { db, mod: carregar('src/controllers/pagamentoController.js', { db }) };
}
const inseriu = (db) => db.calls.some((c) => /INSERT INTO pagamentos/.test(c.sql));
const req = () => criarReq({ body: { plano_id: 9, mac: MAC, ip: '10.0.0.5' } });

test('PIX aguardando recente do mesmo aparelho => devolve o mesmo codigo, sem criar pagamento', async () => {
  const { db, mod } = montar({ retomavel: { id: 40, status: 'aguardando', mp_pagamento_id: 'pay_1', pix_copia_cola: '000201...', pix_qr: 'QR' } });
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(req(), res); } finally { un(); }
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(res.body, { qr_code_base64: 'QR', copia_cola: '000201...', mp_pagamento_id: 'pay_1', pagamento_id: 40, retomado: true });
  assert.ok(!inseriu(db));
});

test('pagamento ja aprovado (voltou do banco) => ja_pago, sem criar outro PIX', async () => {
  const { db, mod } = montar({ retomavel: { id: 41, status: 'approved', mp_pagamento_id: 'pay_2', pix_copia_cola: 'x', pix_qr: 'y' } });
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(req(), res); } finally { un(); }
  assert.deepStrictEqual(res.body, { ja_pago: true, mp_pagamento_id: 'pay_2', pagamento_id: 41 });
  assert.ok(!inseriu(db));
});

test('nada a retomar => segue para criar o PIX novo', async () => {
  const { db, mod } = montar({ retomavel: null });
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(req(), res); } finally { un(); }
  assert.ok(inseriu(db));
});

test('sem a migration 087 (coluna ausente) => nao tenta retomar e gera o PIX normalmente', async () => {
  const { db, mod } = montar({ colunaExiste: false, retomavel: { id: 40, status: 'aguardando', mp_pagamento_id: 'pay_1', pix_copia_cola: 'x', pix_qr: 'y' } });
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(req(), res); } finally { un(); }
  assert.ok(inseriu(db));
  assert.ok(!db.calls.some((c) => /pix_copia_cola, pix_qr FROM pagamentos/.test(c.sql)));
});

test('a busca so olha o mesmo MAC, plano, empresa e valor', async () => {
  const { db, mod } = montar({ retomavel: null });
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(req(), res); } finally { un(); }
  const q = db.calls.find((c) => /pix_copia_cola, pix_qr FROM pagamentos/.test(c.sql));
  assert.ok(q, 'consulta feita');
  assert.match(q.sql, /empresa_id = \? AND plano_id = \?/);
  assert.match(q.sql, /LOWER\(mac\) = LOWER\(\?\)/);
  assert.match(q.sql, /valor = \?/);
  assert.deepStrictEqual(q.params.slice(0, 4), [5, 9, MAC, 500]);
});
