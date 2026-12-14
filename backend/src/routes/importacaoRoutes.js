const express = require("express");
const multer = require("multer");
const path = require("path");
const { promocaoLimiter } = require("../middleware/rateLimiters");
const ctrl = require("../controllers/importacaoController");
const exigeRecurso = require("../middleware/recurso");
const checkPermissao = require("../middleware/checkPermissao");

const router = express.Router();
// Importar grava na base: so Administrador (configuracoes). Previa, campos e modelo seguem com o modulo leads.
const cfg = checkPermissao("configuracoes");

// Planilha so em memoria (nada vai pro disco) e com limite de tamanho
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if ([".csv", ".txt", ".xlsx"].includes(ext)) cb(null, true);
    else cb(new Error("Formato inválido (use CSV ou XLSX)"));
  },
});

const comArquivo = (req, res, next) =>
  upload.single("arquivo")(req, res, (err) => (err ? res.status(400).json({ message: err.message }) : next()));

// Contatos do Google/Outlook/iCloud: CSV ou vCard (.vcf), tambem so em memoria
const uploadContatos = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if ([".csv", ".vcf"].includes(ext)) cb(null, true);
    else cb(new Error("Formato inválido (use CSV ou vCard .vcf)"));
  },
});
const comContatos = (req, res, next) =>
  uploadContatos.single("arquivo")(req, res, (err) => (err ? res.status(400).json({ message: err.message }) : next()));

router.get("/campos", ctrl.campos);
router.get("/modelo.csv", ctrl.modelo);
router.post("/planilha/preview", comArquivo, ctrl.previewPlanilha);
router.post("/planilha/importar", cfg, comArquivo, ctrl.importarPlanilha);
router.post("/google/importar", cfg, promocaoLimiter, comContatos, ctrl.importarGoogle);
router.post("/outlook/importar", cfg, promocaoLimiter, comContatos, ctrl.importarOutlook);
router.post("/icloud/importar", cfg, promocaoLimiter, comContatos, ctrl.importarIcloud);
router.post("/whatsapp/importar", cfg, exigeRecurso("whatsapp"), promocaoLimiter, ctrl.importarWhatsapp);

module.exports = router;
