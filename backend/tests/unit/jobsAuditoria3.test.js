// Achados da auditoria (jobs, router, boas-vindas): cursor do sync, sessao orfa, filas travadas, reservas devolvidas.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { criarDb, carregar } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '../..');
const limpar = (...fs) => fs.forEach((f) => delete require.cache[require.resolve(path.join(ROOT, f))]);
const quieto = async (fn) => { const e = console.error; const w = console.warn; const l = console.log; console.error = console.warn = console.log = () => {}; try { return await fn(); } finally { console.error = e; console.warn = w; console.log = l; } };

// ---------- 2. sessao orfa: tempo ate o ultimo update, acctupdatetime = NOW() ----------
test('limpaSessoesOrfas: acctsessiontime calculado ANTES de acctupdatetime virar NOW(); trava emExecucao', async () => {
  const db = criarDb(() => [{ affectedRows: 2 }]);
  const job = carregar('src/jobs/limpaSessoesOrfas.js', { db });
  const r = await quieto(() => job());
  assert.strictEqual(r.closed, 2);
  const sql = db.calls[0].sql;
  assert.match(sql, /acctsessiontime = GREATEST\(COALESCE\(acctsessiontime, 0\), TIMESTAMPDIFF\(SECOND, acctstarttime, COALESCE\(acctupdatetime, acctstarttime\)\)\)/);
  assert.match(sql, /acctupdatetime = NOW\(\)/);
  assert.ok(sql.indexOf('acctsessiontime =') < sql.indexOf('acctupdatetime = NOW()'));
  // trava
  let liberar; const lento = criarDb(() => new Promise((res) => { liberar = () => res([{ affectedRows: 0 }]); }));
  const job2 = carregar('src/jobs/limpaSessoesOrfas.js', { db: lento });
  const p1 = job2();
  const r2 = await job2();
  assert.strictEqual(r2.pulado, true);
  liberar(); await p1;
});

test('sessaoAtiva.desconectarSessao: ao fechar a linha grava o tempo e acctupdatetime = NOW()', () => {
  const fonte = require('node:fs').readFileSync(path.join(ROOT, 'src/utils/sessaoAtiva.js'), 'utf8');
  assert.match(fonte, /acctsessiontime = GREATEST\(COALESCE\(acctsessiontime, 0\), TIMESTAMPDIFF\(SECOND, acctstarttime, NOW\(\)\)\)/);
  assert.match(fonte, /acctupdatetime = NOW\(\),\s+acctterminatecause = 'Admin-Reset'/);
});

// ---------- 3. cursor do syncConnectionLogs ----------
function fakeConn(rows, sync = { id: 1, last_synced_at: '2026-01-01 00:00:00', last_synced_radacctid: 0 }) {
  const calls = [];
  return {
    calls, release() {},
    async execute(sql, params) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      calls.push({ sql: s, params: params || [] });
      if (/FROM connection_logs_sync/.test(s)) return [[sync]];
      if (/FROM radacct ra/.test(s)) return [rows];
      return [{ affectedRows: 0 }];
    },
  };
}
const linha = (id, sk) => ({ radacctid: id, acctuniqueid: `u${id}`, username: 'e5_52998224725', empresa_id: 5, lead_cpf: null, calledstationid: null, mac: 'AA', ip_atribuido: '', nas_ip: '10.0.0.1', inicio_conexao: sk, fim_conexao: null, sort_key: sk });

test('syncConnectionLogs: cursor com desempate por radacctid (>= na pratica) e lote cheio guarda o ultimo id', async () => {
  const rows = Array.from({ length: 5000 }, (_, i) => linha(100 + i, '2026-02-01 10:00:00'));
  const conn = fakeConn(rows);
  const db = criarDb(); db.getConnection = async () => conn;
  const r = await quieto(() => carregar('src/jobs/syncConnectionLogs.js', { db })());
  assert.strictEqual(r.synced, 5000);
  const q = conn.calls.find((c) => /FROM radacct ra/.test(c.sql));
  assert.match(q.sql, /> \? OR \(COALESCE\(ra\.acctupdatetime, ra\.acctstoptime, ra\.acctstarttime\) = \? AND ra\.radacctid > \?\)/);
  assert.match(q.sql, /ORDER BY sort_key ASC, ra\.radacctid ASC/);
  assert.deepStrictEqual(q.params, ['2026-01-01 00:00:00', '2026-01-01 00:00:00', 0]);
  const upd = conn.calls.find((c) => /UPDATE connection_logs_sync/.test(c.sql));
  assert.strictEqual(upd.params[1], 5099); // lote cheio: o proximo continua depois deste id (sem laco infinito)
});

test('syncConnectionLogs: lote nao cheio zera o desempate (>= cursor) e usa o id gravado na rodada seguinte', async () => {
  const conn = fakeConn([linha(7, '2026-02-01 10:00:00')], { id: 1, last_synced_at: '2026-02-01 10:00:00', last_synced_radacctid: 55 });
  const db = criarDb(); db.getConnection = async () => conn;
  await quieto(() => carregar('src/jobs/syncConnectionLogs.js', { db })());
  const q = conn.calls.find((c) => /FROM radacct ra/.test(c.sql));
  assert.deepStrictEqual(q.params, ['2026-02-01 10:00:00', '2026-02-01 10:00:00', 55]);
  assert.strictEqual(conn.calls.find((c) => /UPDATE connection_logs_sync/.test(c.sql)).params[1], 0);
});

test('syncConnectionLogs: trava emExecucao', async () => {
  let liberar;
  const conn = fakeConn([]);
  const orig = conn.execute;
  conn.execute = async (...a) => { if (/FROM connection_logs_sync/.test(a[0])) await new Promise((res) => { liberar = res; }); return orig(...a); };
  const db = criarDb(); db.getConnection = async () => conn;
  const job = carregar('src/jobs/syncConnectionLogs.js', { db });
  const p1 = quieto(() => job());
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(await job(), { pulado: true });
  liberar(); await p1;
});

// ---------- verificaAssinaturas ----------
function montarAssinaturas({ telefone, falhar }) {
  limpar('src/jobs/verificaAssinaturas.js');
  const gravados = [];
  const db = criarDb((sql, params) => {
    if (/^UPDATE assinaturas a SET a\.status/.test(sql)) return [{ affectedRows: 0 }];
    if (/FROM assinaturas a JOIN empresas e/.test(sql)) return [[{ id: 3, nome: 'Acme', telefone, fim: new Date('2026-12-20') }]];
    if (/^UPDATE assinaturas SET ultimo_aviso/.test(sql)) gravados.push(params);
  });
  const job = carregar('src/jobs/verificaAssinaturas.js', {
    db,
    extras: { 'src/controllers/whatsappController.js': { enviarMensagemEstrita: async () => { if (falhar) throw new Error('evolution fora'); } } },
  });
  return { job, gravados };
}

test('verificaAssinaturas: ultimo_aviso so quando o envio deu certo; apos 3 falhas marca tratado; sem telefone marca tratado', async () => {
  const falha = montarAssinaturas({ telefone: '93999990000', falhar: true });
  await quieto(() => falha.job()); await quieto(() => falha.job());
  assert.strictEqual(falha.gravados.length, 0); // 2 falhas: nada gravado, tenta de novo
  await quieto(() => falha.job());
  assert.ok(falha.gravados.length >= 1); // 3a: para de insistir

  const ok = montarAssinaturas({ telefone: '93999990000', falhar: false });
  await quieto(() => ok.job());
  assert.ok(ok.gravados.length >= 1);

  const sem = montarAssinaturas({ telefone: null, falhar: true });
  await quieto(() => sem.job());
  assert.ok(sem.gravados.length >= 1);
});

// ---------- 4. processaAgendadas: empresa desconectada nao bloqueia as outras ----------
test('processaAgendadas: agendadas de empresa desconectada nao ocupam o lote das demais', async () => {
  limpar('src/jobs/processaAgendadas.js');
  const enviadas = [];
  const pendentes = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: i + 1, empresa_id: 1, conversa_id: 10 + i, tipo: 'mensagem', texto: 'a', enviar_em: new Date(), criado_em: new Date(), admin_id: null })),
    { id: 99, empresa_id: 2, conversa_id: 500, tipo: 'mensagem', texto: 'b', enviar_em: new Date(), criado_em: new Date(), admin_id: null },
  ];
  const statusMudou = [];
  const db = criarDb((sql, params) => {
    if (/FROM whatsapp_agendadas\s+WHERE status = 'pendente'/.test(sql) || /FROM whatsapp_agendadas WHERE status = 'pendente'/.test(sql)) {
      const fora = /NOT IN \(([?,]+)\)/.exec(sql) ? params : [];
      return [pendentes.filter((p) => !fora.includes(p.id)).slice(0, 30)];
    }
    if (/SELECT \* FROM whatsapp_conversas/.test(sql)) return [[{ id: params[0], empresa_id: params[1], telefone: '5593999990000', numero_id: 0, jid: 'x' }]];
    if (/UPDATE whatsapp_agendadas SET status = 'enviada'/.test(sql)) { statusMudou.push(params[0]); return [{ affectedRows: 1 }]; }
  });
  const job = carregar('src/jobs/processaAgendadas.js', {
    db,
    extras: {
      'src/utils/assinatura.js': { temRecurso: async () => true },
      'src/controllers/whatsappController.js': { instanciaConectada: async (emp) => emp === 2 },
      'src/services/whatsappAtendimento.js': { enviarTexto: async (emp) => { enviadas.push(emp); } },
      'src/utils/naoPerturbe.js': { estaBloqueado: async () => false },
    },
  });
  await quieto(() => job());
  assert.deepStrictEqual(enviadas, [2]);
  assert.ok(!statusMudou.some((id) => id <= 30)); // empresa desconectada: nem chegou a reservar a linha
});

// ---------- 4. boasVindas job ----------
test('boasVindas job: lembrete exclui na SQL quem ja recebeu; empresa que falhou nao repete em 1 h', async () => {
  limpar('src/jobs/boasVindas.js');
  const pendSql = []; const lembSql = []; let tentadas = [];
  const db = criarDb((sql, params) => {
    if (/FROM empresas WHERE boas_vindas_em IS NULL/.test(sql)) { pendSql.push({ sql, params }); return [[{ id: 21 }, { id: 22 }].filter((e) => !params.includes(e.id))]; }
    if (/FROM empresas e/.test(sql)) { lembSql.push({ sql, params }); return [[]]; }
  });
  const job = carregar('src/jobs/boasVindas.js', {
    db,
    extras: {
      'src/utils/schemaCache.js': { temColuna: async () => true, limparCache() {} },
      'src/services/boasVindasEmpresa.js': {
        enviarBoasVindas: async (id) => { tentadas.push(id); return { ok: false, motivo: 'erro_envio' }; },
        enviarLembreteAtivacao: async () => ({ ok: true }),
        obterConfig: async () => ({ ativo: true, lembrete_ativacao: { ativo: true } }),
        plataformaId: () => 1,
      },
    },
  });
  await quieto(() => job());
  assert.deepStrictEqual(tentadas, [21, 22]);
  await quieto(() => job());
  assert.deepStrictEqual(tentadas, [21, 22]); // nao repete na hora
  assert.match(pendSql[1].sql, /id NOT IN/);
  assert.match(lembSql[0].sql, /NOT EXISTS \(SELECT 1 FROM empresa_historico h WHERE h\.empresa_id = e\.id AND h\.acao = 'lembrete_ativacao'\)/);
});

// ---------- 7. boas-vindas: sanitizacao e dedupe por telefone ----------
test('limparTextoVar: sem URL, sem quebra de linha, ate 60 caracteres', () => {
  const svc = carregar('src/services/boasVindasEmpresa.js', { db: criarDb() });
  assert.strictEqual(svc.limparTextoVar('Loja X\nhttps://golpe.com/pix  www.mau.com agora'), 'Loja X agora');
  assert.strictEqual(svc.limparTextoVar('a'.repeat(200)).length, 60);
  assert.strictEqual(svc.limparTextoVar('http'), '');
});

test('boas-vindas automaticas: 1 por telefone a cada 24 h (log ok ou memoria); manual nao e barrado', async () => {
  const enviadas = [];
  let jaTemLog = true;
  const db = criarDb((sql) => {
    if (/FROM plataforma_configs/i.test(sql)) return [[]];
    if (/SELECT id, nome, slug, telefone, criado_em FROM empresas/i.test(sql)) return [[{ id: 21, nome: 'Loja\nhttps://golpe.com', slug: 'l', telefone: '(85) 99138-0459', criado_em: new Date() }]];
    if (/FROM whatsapp_logs/i.test(sql)) return [[{ n: jaTemLog ? 1 : 0 }]];
    if (/SELECT \* FROM whatsapp_conversas WHERE empresa_id = \? AND telefone IS NOT NULL/i.test(sql)) return [[{ id: 9, empresa_id: 1, telefone: '5585991380459', jid: 'x@s.whatsapp.net' }]];
    if (/UPDATE empresas SET boas_vindas_em/i.test(sql)) return [{ affectedRows: 1 }];
  });
  const svc = carregar('src/services/boasVindasEmpresa.js', {
    db,
    extras: {
      'src/controllers/whatsappController.js': { instanciaConectada: async () => true, formatarNumeroComNonoDigito: (n) => String(n), enviarMensagemEstrita: async () => {} },
      'src/services/whatsappAtendimento.js': { enviarTexto: async (e, a, c, texto) => { enviadas.push(texto); } },
      'src/utils/schemaCache.js': { temColuna: async () => true, limparCache() {} },
    },
  });
  const r = await svc.enviarBoasVindas(21);                // log ok recente do mesmo telefone
  assert.strictEqual(r.motivo, 'telefone_repetido');
  assert.strictEqual(enviadas.length, 0);
  jaTemLog = false;
  const auto = await svc.enviarBoasVindas(21);
  assert.strictEqual(auto.ok, true);
  assert.ok(!enviadas[0].includes('golpe.com') && !/https?:/.test(enviadas[0]));
  const de = await svc.enviarBoasVindas(21);               // mesma janela: a memoria barra mesmo sem o log
  assert.strictEqual(de.motivo, 'telefone_repetido');
  const manual = await svc.enviarBoasVindas(21, { forcar: true, adminId: 1 });
  assert.strictEqual(manual.ok, true);                     // o envio manual do dono nao entra no dedupe
});

// ---------- 6. alertaEspera: resposta automatica nao encerra a espera ----------
test('alertaEspera: so out humano (automatica = 0) encerra a espera na consulta (a)', async () => {
  limpar('src/jobs/alertaEspera.js');
  const consultas = [];
  const db = criarDb((sql) => { consultas.push(sql); return [[]]; });
  const job = carregar('src/jobs/alertaEspera.js', {
    db,
    extras: {
      'src/utils/schemaCache.js': { temColuna: async () => true, limparCache() {} },
      'src/utils/assinatura.js': { temRecurso: async () => true },
      'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async () => {} },
    },
  });
  void job;
  const fonte = require('node:fs').readFileSync(path.join(ROOT, 'src/jobs/alertaEspera.js'), 'utf8');
  assert.match(fonte, /o\.direcao = 'out' \$\{humano\}\), 0\)/);
});

// ---------- 5. devolucao da reserva em falha de envio ----------
test('renovacaoWhatsapp / avisaExpiracao / posCompra: falha transitoria devolve a reserva ate 3 tentativas', () => {
  const fs = require('node:fs');
  for (const [f, delRe] of [
    ['src/jobs/renovacaoWhatsapp.js', /DELETE FROM whatsapp_cobrancas/],
    ['src/jobs/avisaExpiracao.js', /DELETE FROM whatsapp_avisos_expiracao/],
    ['src/jobs/posCompra.js', /DELETE FROM whatsapp_pos_compra/],
  ]) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.match(src, /MAX_TENTATIVAS = 3/, f);
    assert.match(src, delRe, f);
  }
});

test('posCompra: envio com erro devolve a reserva (1a e 2a vez) e na 3a deixa tratada', async () => {
  limpar('src/jobs/posCompra.js', 'src/services/whatsappPosCompra.js', 'src/services/whatsappAutomacao.js', 'src/utils/naoPerturbe.js', 'src/utils/numeroEnvio.js');
  const notifyReal = require('../../src/services/whatsappNotify');
  const dels = [];
  const db = criarDb((sql, params) => {
    if (/FROM empresa_configs WHERE config_type = 'whatsapp'/.test(sql)) return [[{ empresa_id: 7, config_json: JSON.stringify({ pos_compra: { ativo: true, horas_apos: 2, msg_agradecimento: 'Oi {{nome}}' } }) }]];
    if (/FROM pagamentos pg/.test(sql)) return [[{ id: 100, cliente_id: 9, cpf: null, telefone: null, nome_plano: 'P' }]];
    if (/FROM leads WHERE id = \?/.test(sql)) return [[{ id: 9, nome: 'Maria', telefone: '93988887777', whatsapp_optout: 0 }]];
    if (/SELECT nome FROM empresas/.test(sql)) return [[{ nome: 'Apex' }]];
    if (/INSERT IGNORE INTO whatsapp_pos_compra/.test(sql)) return [{ affectedRows: 1 }];
    if (/DELETE FROM whatsapp_pos_compra/.test(sql)) dels.push(params);
  });
  const job = carregar('src/jobs/posCompra.js', {
    db,
    extras: {
      'src/utils/assinatura.js': { temRecurso: async () => true },
      'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async () => { throw new Error('evolution fora'); } },
      'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async () => {} },
    },
  });
  for (let i = 0; i < 3; i++) await job({ dormir: async () => {} });
  assert.strictEqual(dels.length, 2);
});
