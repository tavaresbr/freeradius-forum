// Limites de leitura de planilha/CSV/XLSX (anti negacao de servico) e importacao em lotes.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const chamadas = [];
const fakeDb = {
  query: async (sql, params) => { chamadas.push({ sql, params }); if (/^\s*SELECT/i.test(sql)) return [[]]; return [{ affectedRows: 1 }]; },
  execute: async () => [{ affectedRows: 1 }],
};
const dbPath = require.resolve(path.join(__dirname, '../../db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const imp = require('../../src/utils/importCadastros');
const { lerContatosGoogle } = require('../../src/utils/googleContatos');

test('CSV com colunas demais e recusado cedo, com erro claro', () => {
  const cab = Array.from({ length: imp.MAX_COLUNAS + 1 }, (_, i) => `c${i}`).join(',');
  assert.throws(() => imp.parseCsv(Buffer.from(`${cab}\n1,2`)), /Máximo de 200 colunas/);
  const ok = Array.from({ length: imp.MAX_COLUNAS }, (_, i) => `c${i}`).join(',');
  assert.strictEqual(imp.parseCsv(Buffer.from(`${ok}\n1`)).cabecalhos.length, imp.MAX_COLUNAS);
});

test('CSV com linhas demais aborta durante a leitura (nao monta tudo)', () => {
  const corpo = 'nome\n' + 'a\n'.repeat(imp.MAX_LINHAS + 5);
  assert.throws(() => imp.parseCsv(Buffer.from(corpo)), /Máximo de 20000 linhas/);
  const exato = 'nome\n' + 'a\n'.repeat(imp.MAX_LINHAS);
  assert.strictEqual(imp.parseCsv(Buffer.from(exato)).linhas.length, imp.MAX_LINHAS);
});

test('CSV com celula gigante (aspas nunca fechadas) e recusado', () => {
  const corpo = 'nome\n"' + 'x'.repeat(imp.MAX_TAM_CELULA + 10);
  assert.throws(() => imp.parseCsv(Buffer.from(corpo)), /Célula com mais de/);
});

test('contatos do Google: mesmos limites do parser (colunas)', () => {
  const cab = Array.from({ length: imp.MAX_COLUNAS + 1 }, (_, i) => `Phone ${i} - Value`).join(',');
  assert.throws(() => lerContatosGoogle(Buffer.from(`${cab}\n1`), 'contatos.csv'), /colunas/);
});

// Monta um zip real pequeno e adultera o tamanho descomprimido declarado no diretorio central.
async function zipComTamanhoDeclarado(declarado, nEntradas = 1) {
  const JSZip = require('jszip');
  const z = new JSZip();
  for (let i = 0; i < nEntradas; i++) z.file(`f${i}.txt`, 'ola');
  const buf = await z.generateAsync({ type: 'nodebuffer' });
  let pos = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  while (pos >= 0 && pos < buf.length) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    buf.writeUInt32LE(declarado, pos + 24);
    pos += 46 + buf.readUInt16LE(pos + 28) + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
  }
  return buf;
}

test('XLSX: tamanho descomprimido declarado gigante e recusado ANTES de carregar', async () => {
  const bomba = await zipComTamanhoDeclarado(0x7fffffff);
  await assert.rejects(imp.lerPlanilha(bomba, 'x.xlsx'), /grande demais depois de descompactada/);
  // soma de varias entradas pequenas que passam do teto
  const soma = await zipComTamanhoDeclarado(20 * 1024 * 1024, 4);
  await assert.rejects(imp.lerPlanilha(soma, 'x.xlsx'), /grande demais/);
});

test('XLSX: entradas demais, lixo e arquivo que nao e zip', async () => {
  const muitas = await zipComTamanhoDeclarado(10, 2100);
  await assert.rejects(imp.lerPlanilha(muitas, 'x.xlsx'), /arquivos internos demais/);
  await assert.rejects(imp.lerPlanilha(Buffer.from('isto nao e um zip'), 'x.xlsx'), /inválido/);
});

test('XLSX valido continua sendo lido (ida e volta com exceljs)', async () => {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('a');
  ws.addRow(['Nome', 'CPF']);
  ws.addRow(['Maria', '529.982.247-25']);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const r = await imp.lerPlanilha(buf, 'ok.xlsx');
  assert.deepStrictEqual(r.cabecalhos, ['Nome', 'CPF']);
  assert.strictEqual(r.linhas[0].Nome, 'Maria');
});

test('processarImportacaoEmLotes: acima de 20000 linhas processa em lotes e soma os resumos', async () => {
  chamadas.length = 0;
  const linhas = [];
  for (let i = 0; i < imp.MAX_LINHAS + 10; i++) linhas.push({ nome: `N${i}`, cpf: '' }); // CPF vazio => erro de linha, barato
  const r = await imp.processarImportacaoEmLotes(linhas, { nome: 'nome', cpf: 'cpf' }, 1, { dryRun: true });
  assert.strictEqual(r.total, imp.MAX_LINHAS + 10);
  assert.strictEqual(r.erros.length, imp.MAX_LINHAS + 10);
  assert.strictEqual(r.erros[imp.MAX_LINHAS].linha, imp.MAX_LINHAS + 2); // numero da linha continua correto no 2o lote
  await assert.rejects(imp.processarImportacao(linhas, { nome: 'nome', cpf: 'cpf' }, 1, { dryRun: true }), /Máximo de 20000/);
});
