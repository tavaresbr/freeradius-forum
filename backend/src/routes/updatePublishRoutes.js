// Publicacao de pacotes de atualizacao (servidor mestre). So o dono da plataforma.
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const authorize = require('../middleware/authorize');
const exigeDonoPlataforma = require('../middleware/exigeDonoPlataforma');
const c = require('../controllers/updatePublishController');

router.use(auth, authorize('super_admin'), exigeDonoPlataforma);

router.get('/status', c.statusPublicacao);

router.get('/autorizados', c.listarAutorizados);
router.post('/autorizados', c.criarAutorizado);
router.put('/autorizados/:aid', c.atualizarAutorizado);
router.post('/autorizados/:aid/nova-chave', c.novaChaveAutorizado);
router.delete('/autorizados/:aid', c.removerAutorizado);

router.get('/', c.listarUpdates);
router.post('/snapshot', c.tirarSnapshot);
router.post('/detect-changes', c.detectarAlteracoes);
router.post('/create', c.criarUpdate);
router.get('/:id', c.obterUpdate);
router.delete('/:id', c.deletarUpdate);

module.exports = router;
