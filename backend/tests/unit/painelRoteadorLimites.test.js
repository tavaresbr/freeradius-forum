// Auditoria painel/roteador: conexao RouterOS que cai, restart do FreeRADIUS coalescido, VPN por empresa,
// downloads confirmados, limites do plano sem corrida e validacao de plano.
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const path = require('node:path');

// ---- banco/assinatura simulados (so o que os modulos testados tocam) ----
const dbPath = require.resolve(path.join(__dirname, '../../db'));
const bd = { respostas: [], erro: null };
const fakeDb = {
  execute: async (sql) => {
    if (bd.erro) throw bd.erro;
    const r = bd.respostas.find((x) => x.re.test(sql));
    return r ? r.out : [[], []];
  },
};
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const { criarConexao, fecharConexao, erroDeSocketRouterOS } = require('../../src/utils/conexaoRouterOS');
const { criarReloader } = require('../../src/utils/reloadRadius');
const { ipNaVpn, ipEhDePeerDaEmpresa } = require('../../src/utils/vpnIp');
const { baixarArquivo } = require('../../src/utils/baixarNoRoteador');
const { validarPlano } = require('../../src/utils/planoValidacao');
const { comTrava, criarComLimite } = require('../../src/utils/limitePlano');
const ass = require('../../src/utils/assinatura');

const palavra = (w) => { const b = Buffer.from(w); return Buffer.concat([Buffer.from([b.length]), b]); };
const frase = (...w) => Buffer.concat([...w.map(palavra), Buffer.from([0])]);

// ---------------------------------------------------------------- 1. conexao
test('socket do roteador cai depois do login: nao gera excecao nao tratada e a chamada falha com erro', async () => {
  const srv = net.createServer((s) => {
    let buf = Buffer.alloc(0);
    s.on('error', () => {});
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const words = []; let i = 0; let completo = false;
        while (i < buf.length) {
          const len = buf[i];
          if (len === 0) { completo = true; i++; break; }
          if (i + 1 + len > buf.length) break;
          words.push(buf.slice(i + 1, i + 1 + len).toString()); i += 1 + len;
        }
        if (!completo) break;
        buf = buf.slice(i);
        const tag = (words.find((w) => w.startsWith('.tag=')) || '');
        if (words[0] === '/login') {
          s.write(frase('!done', ...(tag ? [tag] : [])));
          setTimeout(() => s.destroy(), 20); // derruba depois do login
        }
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const naoTratadas = [];
  const h = (e) => naoTratadas.push(e);
  process.on('uncaughtException', h);
  const conn = criarConexao({ host: '127.0.0.1', user: 'a', password: 'b', port: srv.address().port, timeout: 2 });
  try {
    await conn.connect();
    const r = await Promise.race([
      conn.write('/system/resource/print').then(() => 'ok', (e) => ({ erro: e })),
      new Promise((res) => setTimeout(() => res('TIMEOUT'), 1500)),
    ]);
    // rejeitou ou expirou: o que importa e' nao haver excecao solta
    assert.notStrictEqual(r, 'ok');
    await new Promise((res) => setTimeout(res, 200));
    assert.deepStrictEqual(naoTratadas, [], 'nenhuma uncaughtException');
    await fecharConexao(conn); // nunca lanca
  } finally {
    process.off('uncaughtException', h);
    srv.close();
  }
});

test('criarConexao registra o listener de erro e emitir `error` nao lanca', () => {
  class Falsa { constructor() { this.l = {}; } on(ev, fn) { this.l[ev] = fn; } }
  const conn = criarConexao({ host: '10.8.0.9' }, { RouterOSAPIClass: Falsa });
  assert.strictEqual(typeof conn.l.error, 'function');
  assert.doesNotThrow(() => conn.l.error(Object.assign(new Error('x'), { code: 'ECONNRESET' })));
});

test('erroDeSocketRouterOS: so e nao fatal com stack da node-routeros E (codigo de socket OU !empty); o resto e fatal', () => {
  const stackRos = 'Error\n at x (/app/node_modules/node-routeros/dist/connector/Connector.js:1:1)';
  for (const code of ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH']) {
    // do roteador: nao fatal
    assert.strictEqual(erroDeSocketRouterOS(Object.assign(new Error('x'), { code, stack: stackRos })), true, code);
    // do MySQL/outro socket (sem node-routeros no stack): fatal
    assert.strictEqual(erroDeSocketRouterOS(Object.assign(new Error('x'), { code })), false, code + ' fora da lib');
  }
  assert.strictEqual(erroDeSocketRouterOS(Object.assign(new Error('Tried to process unknown reply: !empty'), { stack: stackRos })), true);
  assert.strictEqual(erroDeSocketRouterOS(Object.assign(new Error('x'), { errno: 'UNKNOWNREPLY', stack: stackRos })), true);
  // stack da lib mas erro de programacao: fatal
  assert.strictEqual(erroDeSocketRouterOS(Object.assign(new TypeError('undefined is not a function'), { stack: stackRos })), false);
  assert.strictEqual(erroDeSocketRouterOS(new Error('mensagem !empty fora da lib')), false);
  assert.strictEqual(erroDeSocketRouterOS(new TypeError('undefined is not a function')), false);
  assert.strictEqual(erroDeSocketRouterOS(null), false);
});

test('server.js: uncaughtException nao encerra para erro de socket do RouterOS', () => {
  const fonte = require('node:fs').readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  assert.match(fonte, /erroDeSocketRouterOS/);
  assert.match(fonte, /process\.on\('uncaughtException'/);
});

test('todo ponto que cria conexao RouterOS usa a fabrica (nenhum `new RouterOSAPI` solto)', () => {
  const fs = require('node:fs');
  const raiz = path.join(__dirname, '../../src');
  const achados = [];
  const varrer = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) varrer(p);
      else if (e.name.endsWith('.js') && !p.endsWith('utils/conexaoRouterOS.js')) {
        if (/new RouterOSAPI\(/.test(fs.readFileSync(p, 'utf8'))) achados.push(path.relative(raiz, p));
      }
    }
  };
  varrer(raiz);
  assert.deepStrictEqual(achados, []);
});

// ---------------------------------------------------------------- 2. restart coalescido
test('reloadRadius: 1 por vez, no maximo 1 a cada janela, pedido pendente roda uma vez no fim', async () => {
  let agora = 1_000_000;
  const timers = [];
  let execucoes = 0;
  let liberar;
  const r = criarReloader({
    janelaMs: 30000,
    agora: () => agora,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: () => {},
    executar: () => { execucoes++; return new Promise((res) => { liberar = res; }); },
  });
  r.pedir();
  assert.strictEqual(execucoes, 1);
  r.pedir(); r.pedir(); // durante a execucao: so marca pendente
  assert.strictEqual(execucoes, 1);
  liberar(); await new Promise((res) => setImmediate(res));
  assert.strictEqual(timers.length, 1, 'agendou o pendente para o fim da janela');
  assert.ok(timers[0].ms > 0 && timers[0].ms <= 30000);
  agora += 10000; r.pedir(); // dentro da janela: nao executa nem agenda de novo
  assert.strictEqual(execucoes, 1);
  assert.strictEqual(timers.length, 1);
  agora += 30000; timers[0].fn(); // fim da janela
  assert.strictEqual(execucoes, 2);
  liberar(); await new Promise((res) => setImmediate(res));
  assert.strictEqual(r._estado().pendente, false);
  // sem pedido pendente e fora da janela: executa na hora
  agora += 31000; r.pedir();
  assert.strictEqual(execucoes, 3);
});

test('reloadRadius: falha do restart nao quebra nem trava a fila', async () => {
  let n = 0;
  const r = criarReloader({ janelaMs: 0, executar: async () => { n++; throw new Error('systemctl falhou'); } });
  r.pedir(); await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
  r.pedir(); await new Promise((res) => setImmediate(res));
  assert.ok(n >= 2);
});

test('mikrotikRoutes: PUT so reinicia o RADIUS quando IP/secret mudam e o limite por usuario cobre POST/PUT/DELETE', () => {
  const { limitarEscritaEquipamento } = require('../../src/middleware/limitesPainel');
  let seguiu = 0;
  limitarEscritaEquipamento({ method: 'GET', path: '/' }, {}, () => seguiu++);
  limitarEscritaEquipamento({ method: 'POST', path: '/5/testar' }, {}, () => seguiu++);
  assert.strictEqual(seguiu, 2, 'leitura e acoes /:id/algo passam sem limitador');
  const fonte = require('node:fs').readFileSync(path.join(__dirname, '../../src/routes/mikrotikRoutes.js'), 'utf8');
  assert.match(fonte, /ipAntigo !== String\(dados\.ip\)\.trim\(\) \|\| String\(atual\.senha/);
});

// ---------------------------------------------------------------- 3. VPN e porta
test('vpnIp: faixa 10.8.0.0/24 e peers da empresa', () => {
  assert.strictEqual(ipNaVpn('10.8.0.7'), true);
  assert.strictEqual(ipNaVpn('10.8.1.7'), false);
  assert.strictEqual(ipNaVpn('192.168.1.1'), false);
  assert.strictEqual(ipNaVpn('abc'), false);
  const peers = [{ address: '10.8.0.7/32' }, { address: '10.8.0.8' }];
  assert.strictEqual(ipEhDePeerDaEmpresa('10.8.0.7', peers), true);
  assert.strictEqual(ipEhDePeerDaEmpresa('10.8.0.9', peers), false);
});

test('validarGateway: porta inteira 1-65535', () => {
  const { validarGateway } = require('../../src/routes/mikrotikRoutes');
  const base = { nome: 'RB', ip: '192.168.9.9', usuario: 'u', senha: 's' };
  assert.ok(validarGateway({ ...base, porta: 8728 }).dados);
  assert.strictEqual(validarGateway({ ...base, porta: '8728' }).dados.porta, 8728);
  for (const ruim of [0, 70000, 'abc', '12.5', -1, 1.5]) {
    assert.match(validarGateway({ ...base, porta: ruim }).erro, /Porta inválida/, String(ruim));
  }
  assert.match(validarGateway({ ...base }).erro, /obrigat/); // mikrotik exige porta
  assert.ok(validarGateway({ nome: 'AP', ip: '192.168.9.9', senha: 's', tipo: 'omada' }).dados); // omada sem porta
});

// ---------------------------------------------------------------- 4. download confirmado
function roteador({ fetch, arquivos }) {
  const estado = { chamadas: [], arquivos: arquivos.slice() };
  return {
    estado,
    async write(cmd, args) {
      estado.chamadas.push(cmd);
      if (cmd === '/file/print') return estado.arquivos.shift() || [];
      if (cmd === '/tool/fetch') return fetch(args, estado);
      return [];
    },
  };
}
const sem = async () => {};

test('baixarArquivo: mensagem de erro do roteador (string) NAO e sucesso; cai no HTTP', async () => {
  const conn = roteador({
    arquivos: [[], [], [], [], [], []],
    fetch: (args) => { if (args.includes('=mode=https')) throw new Error('failure: could not resolve host'); return [{ status: 'finished' }]; },
  });
  const r = await baixarArquivo(conn, { urlHttps: 'https://x/a', urlHttp: 'http://x/a', dstPath: 'hotspot/login.html', esperar: sem, tentativasConfirmacao: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.via, 'HTTP');
});

test('baixarArquivo: falha nos dois e arquivo nao aparece = erro com os motivos', async () => {
  const conn = roteador({ arquivos: [], fetch: () => { throw new Error('failure: connection refused'); } });
  const r = await baixarArquivo(conn, { urlHttps: 'https://x/a', urlHttp: 'http://x/a', dstPath: 'hotspot/login.html', esperar: sem, tentativasConfirmacao: 1 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.motivos.length, 2);
  assert.match(r.motivos[0], /HTTPS: .*connection refused/);
});

test('baixarArquivo: resposta expirou mas /file/print mostra arquivo novo = confirmado', async () => {
  const conn = roteador({
    arquivos: [[{ name: 'hotspot/status.html', size: '10', 'creation-time': 'a' }], [{ name: 'hotspot/status.html', size: '99', 'creation-time': 'b' }]],
    fetch: () => new Promise(() => {}), // nunca responde
  });
  const r = await baixarArquivo(conn, { urlHttps: 'https://x/a', dstPath: 'hotspot/status.html', timeoutMs: 20, esperar: sem, tentativasConfirmacao: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.confirmado, true);
});

test('baixarArquivo: linha status=failed e' + " falha", async () => {
  const conn = roteador({ arquivos: [], fetch: () => [{ status: 'failed' }] });
  const r = await baixarArquivo(conn, { urlHttps: 'https://x/a', dstPath: 'hotspot/login.html', esperar: sem, tentativasConfirmacao: 1 });
  assert.strictEqual(r.ok, false);
});

// ---------------------------------------------------------------- 6. limites do plano
test('comTrava serializa a mesma chave e libera mesmo se a funcao lanca', async () => {
  const ordem = [];
  const a = comTrava('k', async () => { ordem.push('a1'); await new Promise((r) => setTimeout(r, 30)); ordem.push('a2'); });
  const b = comTrava('k', async () => { ordem.push('b1'); throw new Error('boom'); });
  const c = comTrava('k', async () => { ordem.push('c1'); });
  await a; await b.catch(() => {}); await c;
  assert.deepStrictEqual(ordem, ['a1', 'a2', 'b1', 'c1']);
});

test('criarComLimite: pedidos simultaneos nao passam do limite do plano', async () => {
  const orig = { s: ass.checarLimiteSeguro, e: ass.excedeuLimite };
  let linhas = 0; const LIMITE = 2;
  ass.checarLimiteSeguro = async () => ({ ok: linhas < LIMITE, mensagem: 'Limite do plano atingido' });
  ass.excedeuLimite = async () => linhas > LIMITE;
  try {
    const tentativa = () => criarComLimite(1, 'equipamentos', {
      inserir: async () => { await new Promise((r) => setTimeout(r, 5)); linhas++; return linhas; },
      desfazer: async () => { linhas--; },
    });
    const rs = await Promise.all([1, 2, 3, 4, 5].map(tentativa));
    assert.strictEqual(rs.filter((r) => r.ok).length, 2);
    assert.strictEqual(linhas, 2);
    assert.ok(rs.filter((r) => !r.ok).every((r) => r.status === 403));
  } finally { ass.checarLimiteSeguro = orig.s; ass.excedeuLimite = orig.e; }
});

test('criarComLimite: reconferencia depois do INSERT desfaz a linha que passou do limite (outro processo)', async () => {
  const orig = { s: ass.checarLimiteSeguro, e: ass.excedeuLimite };
  let desfeito = null;
  ass.checarLimiteSeguro = async () => ({ ok: true });
  ass.excedeuLimite = async () => true;
  try {
    const r = await criarComLimite(1, 'admins', { inserir: async () => 77, desfazer: async (id) => { desfeito = id; } });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.status, 403);
    assert.strictEqual(desfeito, 77);
  } finally { ass.checarLimiteSeguro = orig.s; ass.excedeuLimite = orig.e; }
});

test('criarComLimite: falha da checagem (503) nao insere nada', async () => {
  const orig = ass.checarLimiteSeguro;
  ass.checarLimiteSeguro = async () => ({ ok: false, status: 503, mensagem: 'indisponivel' });
  let inseriu = false;
  try {
    const r = await criarComLimite(1, 'portais', { inserir: async () => { inseriu = true; }, desfazer: async () => {} });
    assert.deepStrictEqual([r.ok, r.status, inseriu], [false, 503, false]);
  } finally { ass.checarLimiteSeguro = orig; }
});

test('checarLimiteSeguro: erro de banco falha FECHADO (503); tabela/coluna ausente libera', async () => {
  ass.invalidar();
  bd.erro = Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
  let r = await ass.checarLimiteSeguro(9, 'equipamentos');
  assert.deepStrictEqual([r.ok, r.status], [false, 503]);
  ass.invalidar();
  bd.erro = Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE', errno: 1146 });
  r = await ass.checarLimiteSeguro(9, 'equipamentos');
  assert.strictEqual(r.ok, true);
  ass.invalidar();
  bd.erro = Object.assign(new Error('bad field'), { code: 'ER_BAD_FIELD_ERROR', errno: 1054 });
  r = await ass.checarLimiteSeguro(9, 'portais');
  assert.strictEqual(r.ok, true);
  bd.erro = null;
});

test('excedeuLimite: conta com a linha nova (n > limite)', async () => {
  ass.invalidar();
  bd.respostas = [
    { re: /FROM assinaturas/, out: [[{ status: 'ativa', vence_em: new Date(Date.now() + 864e5), max_equipamentos: 2, max_admins: null }]] },
    { re: /COUNT\(\*\) AS n FROM mikrotiks/, out: [[{ n: 3 }]] },
    { re: /COUNT\(\*\) AS n FROM admins/, out: [[{ n: 99 }]] },
  ];
  assert.strictEqual(await ass.excedeuLimite(1, 'equipamentos'), true);
  assert.strictEqual(await ass.excedeuLimite(1, 'admins'), false); // ilimitado
  bd.respostas = [];
});

// ---------------------------------------------------------------- 7. planos
test('validarPlano: aceita plano normal e normaliza numeros', () => {
  const r = validarPlano({ nome: ' Plano 1h ', valor: 1500, duracao_minutos: '60', velocidade_down: 10, velocidade_up: '5', shared_users: 1 });
  assert.deepStrictEqual(r.dados, { nome: 'Plano 1h', valor: 1500, duracao_minutos: 60, velocidade_down: 10, velocidade_up: 5, shared_users: 1 });
  assert.strictEqual(validarPlano({ nome: 'x', valor: 0, duracao_minutos: 1, velocidade_down: 1, velocidade_up: 1 }).dados.shared_users, null);
});

test('validarPlano: recusa o que entraria no Mikrotik-Rate-Limit ou quebra o plano', () => {
  const ok = { nome: 'P', valor: 0, duracao_minutos: 60, velocidade_down: 10, velocidade_up: 10 };
  const casos = [
    { nome: '' }, { nome: 'a'.repeat(101) }, { nome: 5 },
    { valor: -1 }, { valor: 1.5 }, { valor: 'abc' }, { valor: undefined },
    { duracao_minutos: 0 }, { duracao_minutos: 525601 }, { duracao_minutos: 'x' },
    { velocidade_down: 0 }, { velocidade_down: -5 }, { velocidade_down: 10001 },
    { velocidade_up: '10M/10M' }, { velocidade_up: '1 /ip x' }, { velocidade_up: 'NaN' }, { velocidade_up: null },
    { shared_users: 0 }, { shared_users: 'a' },
  ];
  for (const c of casos) {
    const r = validarPlano({ ...ok, ...c });
    assert.ok(r.erro, JSON.stringify(c));
  }
  assert.ok(validarPlano({ ...ok, velocidade_down: '2.5' }).dados);
});

test('planController: atualizarPlano 404 fora da empresa, validacao 400 e envio so para MikroTik', async () => {
  bd.respostas = [];
  const ctrl = require('../../src/controllers/planController');
  const res = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
  let r = res();
  await ctrl.atualizarPlano({ params: { id: 1 }, body: { nome: '', valor: 0 }, empresa_id: 1 }, r);
  assert.strictEqual(r.code, 400);
  r = res();
  await ctrl.atualizarPlano({ params: { id: 1 }, body: { nome: 'P', valor: 0, duracao_minutos: 60, velocidade_down: 1, velocidade_up: 1 }, empresa_id: 1 }, r);
  assert.strictEqual(r.code, 404); // fakeDb nao acha o plano
  bd.respostas = [
    { re: /FROM planos WHERE id/, out: [[{ id: 1, mikrotik_id: 3, nome: 'P', velocidade_down: 1, velocidade_up: 1 }]] },
    { re: /FROM mikrotiks WHERE id/, out: [[{ id: 3, tipo: 'omada', ip: '1.1.1.1' }]] },
  ];
  r = res();
  await ctrl.enviarParaMikrotik({ params: { id: 1 }, empresa_id: 1 }, r);
  assert.strictEqual(r.code, 400);
  bd.respostas = [];
});
