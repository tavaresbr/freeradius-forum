"use strict";
// Mesma fonte do middleware checkPermissao (admin_grupos/grupo_permissoes), para decidir DENTRO do controller
// se o usuario logado tem uma permissao de modulo (ex.: so Administrador tem `configuracoes`).
const { getPermissoesConsolidadas } = require("../controllers/grupoPermissaoController");

/** super_admin sempre; os demais so com a acao liberada no modulo por algum grupo. Erro de banco = false (fail-closed). */
async function temPermissaoModulo(req, modulo, acao = "ver") {
  if (req.user && req.user.role === "super_admin") return true;
  if (!req.user || !req.user.id) return false;
  try {
    const permissoes = await getPermissoesConsolidadas(req.user.id);
    return !!(permissoes[modulo] && permissoes[modulo][acao]);
  } catch (err) {
    console.error("Erro ao conferir permissao:", err.message);
    return false;
  }
}

module.exports = { temPermissaoModulo };
