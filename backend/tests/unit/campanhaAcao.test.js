const test = require('node:test');
const assert = require('node:assert');
const { resolverAcao, telefoneBR } = require('../../src/utils/campanhaAcao');

const ok = (e) => { const r = resolverAcao(e); assert.ok(r.ok, r.erro); return r.valor; };
const erro = (e) => { const r = resolverAcao(e); assert.strictEqual(r.ok, false); return r.erro; };

test('whatsapp: monta wa.me com DDI 55 e mensagem codificada', () => {
  const r = ok({ acao_tipo: 'whatsapp', acao_valor: '(93) 99234-2949', acao_mensagem: 'Olá! Quero 500 mega', acao_rotulo: 'Chamar' });
  assert.strictEqual(r.link_destino, 'https://wa.me/5593992342949?text=' + encodeURIComponent('Olá! Quero 500 mega'));
  assert.strictEqual(r.acao_rotulo, 'Chamar');
});

test('whatsapp: sem mensagem nao leva ?text; numero invalido e recusado', () => {
  assert.strictEqual(ok({ acao_tipo: 'whatsapp', acao_valor: '93992342949' }).link_destino, 'https://wa.me/5593992342949');
  assert.match(erro({ acao_tipo: 'whatsapp', acao_valor: '123' }), /inválido/);
});

test('telefone: decide por comprimento (DDD 55 nao e DDI)', () => {
  assert.strictEqual(telefoneBR('55 99999-9999'), '5555999999999');
  assert.strictEqual(telefoneBR('5593992342949'), '5593992342949');
  assert.strictEqual(telefoneBR('99'), null);
});

test('redes: aceita @usuario, usuario e link do proprio dominio', () => {
  assert.strictEqual(ok({ acao_tipo: 'telegram', acao_valor: '@tavaresfibra' }).link_destino, 'https://t.me/tavaresfibra');
  assert.strictEqual(ok({ acao_tipo: 'instagram', acao_valor: 'tavares.fibra' }).link_destino, 'https://www.instagram.com/tavares.fibra');
  assert.strictEqual(ok({ acao_tipo: 'x', acao_valor: 'https://twitter.com/abc' }).link_destino, 'https://twitter.com/abc');
  assert.strictEqual(ok({ acao_tipo: 'facebook', acao_valor: 'https://www.facebook.com/pagina' }).link_destino, 'https://www.facebook.com/pagina');
});

test('redes: link de outro dominio e usuario com lixo sao recusados', () => {
  assert.match(erro({ acao_tipo: 'telegram', acao_valor: 'https://evil.com/x' }), /Telegram/);
  assert.match(erro({ acao_tipo: 'instagram', acao_valor: 'https://instagram.com.evil.com/x' }), /Instagram/);
  assert.match(erro({ acao_tipo: 'facebook', acao_valor: 'a b/c' }), /inválido/);
});

test('site: so http(s); javascript: e recusado', () => {
  assert.strictEqual(ok({ acao_tipo: 'site', acao_valor: 'https://exemplo.com.br/oferta' }).link_destino, 'https://exemplo.com.br/oferta');
  assert.ok(erro({ acao_tipo: 'site', acao_valor: 'javascript:alert(1)' }));
});

test('ligar e e-mail geram tel: e mailto: so pelo servidor', () => {
  assert.strictEqual(ok({ acao_tipo: 'ligar', acao_valor: '(93) 99234-2949' }).link_destino, 'tel:+5593992342949');
  assert.strictEqual(ok({ acao_tipo: 'email', acao_valor: 'a@b.com', acao_mensagem: 'Quero fibra' }).link_destino, 'mailto:a@b.com?subject=Quero%20fibra');
  assert.ok(erro({ acao_tipo: 'email', acao_valor: 'a@b.com?cc=x@y.com' }));
});

test('nenhum/vazio zera tudo; tipo desconhecido e valor vazio sao recusados; rotulo limitado', () => {
  const n = ok({ acao_tipo: 'nenhum', acao_valor: 'x' });
  assert.deepStrictEqual(n, { acao_tipo: null, acao_valor: null, acao_mensagem: null, acao_rotulo: null, link_destino: null });
  assert.strictEqual(ok({}).link_destino, null);
  assert.match(erro({ acao_tipo: 'tiktok', acao_valor: 'a' }), /inválido/);
  assert.match(erro({ acao_tipo: 'site', acao_valor: '' }), /destino/);
  assert.match(erro({ acao_tipo: 'site', acao_valor: 'https://a.com', acao_rotulo: 'x'.repeat(41) }), /texto do botão/);
});
