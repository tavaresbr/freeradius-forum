// Celulas de CSV seguras para abrir no Excel/LibreOffice/Sheets: dados que o cliente controla
// (nome, termo, SSID, username...) podem comecar com = + - @ tab ou CR e virar formula (CSV injection).
// Mesma regra de leadController.exportarLeadsCSV; uso unico para os relatorios de compliance.

/** Neutraliza formula: prefixa apostrofo quando o texto comeca com = + - @ tab ou CR. */
function neutralizarFormula(v) {
  const t = v == null ? "" : String(v);
  return /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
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
