// Celulas de CSV seguras para abrir no Excel/LibreOffice/Sheets: dados que o cliente controla
// (nome, termo, SSID, username...) podem comecar com = + - @ tab ou CR e virar formula (CSV injection).
// Mesma regra de leadController.exportarLeadsCSV; uso unico para os relatorios de compliance.

// Valores que comecam com + ou - mas sao so telefone (+5593...) ou numero negativo puro nao sao formula:
// neutraliza-los so estragaria o dado de prova ('+55...). O resto continua neutralizado.
const SO_TELEFONE = /^\+\d[\d\s().-]{7,}$/;
const SO_NUMERO_NEGATIVO = /^-\d+([.,]\d+)?$/;

/** Neutraliza formula: prefixa apostrofo quando o texto comeca com = + - @ tab ou CR (exceto telefone e numero negativo puro). */
function neutralizarFormula(v) {
  const t = v == null ? "" : String(v);
  if (!/^[=+\-@\t\r]/.test(t)) return t;
  if (SO_TELEFONE.test(t) || SO_NUMERO_NEGATIVO.test(t)) return t;
  return `'${t}`;
}

/** Celula entre aspas, sem formula e com aspas internas dobradas. */
function celulaCsv(v) {
  return `"${neutralizarFormula(v).replace(/"/g, '""')}"`;
}

/** Linha de CSV (separada por virgula) a partir de uma lista de valores. */
function linhaCsv(valores) {
  return valores.map(celulaCsv).join(",");
}

module.exports = { neutralizarFormula, celulaCsv, linhaCsv };
