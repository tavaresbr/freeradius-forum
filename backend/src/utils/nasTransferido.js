"use strict";
// Equipamento transferido de empresa (mikrotiks.transferido_em, migration 085): o NAS-IP so atribui uma sessao do
// radacct ao dono ATUAL do equipamento se ela comecou depois da transferencia. As anteriores deixam de casar com o
// equipamento e caem nas demais formas de achar a empresa (dono do username em radius_users, prefixo e<id>_), isto e,
// continuam sendo da empresa antiga. Sem a coluna (migration nao rodou) o filtro e' vazio (comportamento antigo).
const { temColuna } = require("./schemaCache");

/** Trecho para acrescentar ao ON do JOIN mikrotiks (`m`) x radacct (`ra`). */
async function filtroNasPorData(m = "m", ra = "ra") {
  if (!(await temColuna("mikrotiks", "transferido_em"))) return "";
  return ` AND (${m}.transferido_em IS NULL OR ${ra}.acctstarttime >= ${m}.transferido_em)`;
}

module.exports = { filtroNasPorData };
