const express = require("express");
const router = express.Router();
const auth = require("../middleware/auth");
const authorize = require("../middleware/authorize");
const {
  listarGrupos, obterGrupo, criarGrupo, atualizarGrupo, deletarGrupo,
  listarAdminsGrupo, vincularAdmin, desvincularAdmin,
  obterPermissoesAdmin, listarModulos
} = require("../controllers/grupoPermissaoController");
const exigeDonoPlataforma = require("../middleware/exigeDonoPlataforma");
const { listarTodosAdmins } = require("../controllers/empresaController");

// Tabelas grupos_permissao/admin_grupos sao globais (sem empresa_id): apenas
// super_admin pode gerir, senao owner de uma empresa afetaria todas as outras.
router.use(auth, authorize('super_admin'));
// Escrita (criar/editar/excluir grupo, vincular/desvincular admin) so o DONO da plataforma: um super admin comum
// (ex.: de uma revenda) poderia dar acesso completo a qualquer admin de qualquer empresa. Leitura segue para super_admin.
router.use((req, res, next) => (["GET", "HEAD", "OPTIONS"].includes(req.method) ? next() : exigeDonoPlataforma(req, res, next)));

router.get("/modulos", listarModulos);
router.get("/", listarGrupos);
router.post("/", criarGrupo);
// Lista admins de TODAS as empresas: so o dono da plataforma (leitura tambem).
router.get("/admins/todos", exigeDonoPlataforma, listarTodosAdmins);
router.get("/admin/:adminId/permissoes", obterPermissoesAdmin);
router.get("/:id", obterGrupo);
router.put("/:id", atualizarGrupo);
router.delete("/:id", deletarGrupo);
router.get("/:id/admins", listarAdminsGrupo);
router.post("/:id/vincular-admin", vincularAdmin);
router.delete("/:id/desvincular-admin/:adminId", desvincularAdmin);

module.exports = router;
