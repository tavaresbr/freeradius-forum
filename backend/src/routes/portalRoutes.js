const express = require("express");
const exigeRecurso = require("../middleware/recurso");
const { promocaoLimiter } = require("../middleware/rateLimiters");
const router = express.Router();
const ctrl = require("../controllers/portalController");
const db = require("../../db");
const assinaturaImagem = require("../middleware/assinaturaImagem");

const multer = require("multer");
const path = require("path");
const fs = require('fs');

const uploadsDir = path.join(__dirname, '../../../frontend/dist/uploads/logos');
const publicUploadsDir = path.join(__dirname, '../../../frontend/public/uploads/logos');
[uploadsDir, publicUploadsDir].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

// Extensao derivada do MIME real (nunca do nome do arquivo, que o cliente
// controla). SVG bloqueado (pode conter <script> -> XSS).
const MIME_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (req, file, cb) => {
    const ext = MIME_EXT[file.mimetype] || '.bin';
    const id = parseInt(req.params.id, 10) || 0;
    cb(null, `portal-${id}-${Date.now()}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 2 * 1024 * 1024 }, fileFilter: (req, file, cb) => {
  if (MIME_EXT[file.mimetype]) cb(null, true);
  else cb(new Error('Apenas imagens JPG, PNG, GIF ou WEBP são permitidas'));
}});

// Fundo do portal celular: nome proprio (so este padrao e' aceito como imagem de fundo pelo servidor).
const storageFundo = multer.diskStorage({
  destination: uploadsDir,
  filename: (req, file, cb) => cb(null, `portal-fundo-${parseInt(req.params.id, 10) || 0}-${Date.now()}${MIME_EXT[file.mimetype] || '.bin'}`),
});
const uploadFundo = multer({ storage: storageFundo, limits: { fileSize: 2 * 1024 * 1024 }, fileFilter: (req, file, cb) => {
  if (MIME_EXT[file.mimetype]) cb(null, true);
  else cb(new Error('Apenas imagens JPG, PNG, GIF ou WEBP são permitidas'));
}});

// O portal tem que ser da empresa ANTES de o multer gravar o arquivo (senao sobra arquivo orfao em disco).
const portalDaEmpresa = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: "Portal não encontrado" });
    const [[portal]] = await db.execute("SELECT id FROM portais WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });
    next();
  } catch (err) {
    console.error("Erro ao conferir portal do upload:", err.message);
    res.status(500).json({ message: "Erro ao enviar a logo" });
  }
};

// Middleware to copy file to public as well for dev environment
const copyToPublic = (req, res, next) => {
  if (req.file) {
    const pubPath = path.join(publicUploadsDir, req.file.filename);
    fs.copyFileSync(req.file.path, pubPath);
  }
  next();
};

router.get("/", ctrl.listarPortais);
router.post("/", ctrl.criarPortal);
router.put("/:id", ctrl.atualizarPortal);
router.delete("/:id", ctrl.deletarPortal);
router.get("/:id/preview", ctrl.previewPortal);
router.post("/:id/logo", portalDaEmpresa, upload.single('logo'), assinaturaImagem, copyToPublic, ctrl.uploadLogo);
router.delete("/:id/logo", ctrl.removerLogo);
router.post("/:id/fundo", portalDaEmpresa, uploadFundo.single('fundo'), assinaturaImagem, copyToPublic, ctrl.uploadFundo);
router.delete("/:id/fundo", ctrl.removerFundo);
router.put("/:portalId/campanha", ctrl.vincularCampanha);
router.post("/:id/whatsapp-preview", exigeRecurso("whatsapp"), ctrl.whatsappPreview);
router.post("/:id/whatsapp-teste", exigeRecurso("whatsapp"), promocaoLimiter, ctrl.whatsappTeste);

module.exports = router;
