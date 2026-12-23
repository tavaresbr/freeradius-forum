const express = require("express");
const router = express.Router();
const auth = require("../middleware/auth");
const tenant = require("../middleware/tenant");
const exigeAssinatura = require("../middleware/assinatura");
const checkPermissao = require("../middleware/checkPermissao");
const { cartaoHotspotLimiters, cupomFalhasLimiter } = require("../middleware/rateLimiters");
const {
  gerarPagamento,
  gerarPagamentoCartao,
  obterPublicKey,
  notificacaoWebhook,
  listarPagamentosAprovados,
  liberarManual,
  listarTodosPagamentos,
  verificarStatusPagamento,
  proxyDeviceSession,
  liberarPixTrial,
  retomarPagamento,
  sincronizarPagamentos
} = require("../controllers/pagamentoController");

// Rotas públicas (captive portal)
router.post("/gerar", cupomFalhasLimiter, gerarPagamento);
router.post("/gerar-cartao", ...cartaoHotspotLimiters, cupomFalhasLimiter, gerarPagamentoCartao);
router.post("/mp-device-session/:tipo", proxyDeviceSession);
router.get("/mp-public-key", obterPublicKey);
router.post("/notificacao", notificacaoWebhook);
router.post("/asaas/webhook/:token", require("../controllers/asaasController").webhook);
router.post("/efi/webhook/:token", require("../controllers/efiController").webhook);
router.post("/efi/webhook/:token/pix", require("../controllers/efiController").webhook);
// Cartao Efí: notificacao (form-urlencoded, so um token) e ponte da biblioteca que gera o payment_token no navegador
router.post("/efi/notificacao/:token", express.urlencoded({ extended: false, limit: "10kb" }), require("../controllers/efiController").notificacaoCartao);
router.all("/efi-lib/:alvo/*caminho", require("../controllers/efiController").proxyLib);
router.get("/status", verificarStatusPagamento);
router.get("/retomar", retomarPagamento);
router.post("/pix-trial", liberarPixTrial);

// Rotas protegidas (admin)
router.get("/aprovados", auth, tenant, exigeAssinatura, checkPermissao("pagamentos"), listarPagamentosAprovados);
router.post("/sincronizar", auth, tenant, exigeAssinatura, checkPermissao("pagamentos"), sincronizarPagamentos);
router.post("/sincronizar/:id", auth, tenant, exigeAssinatura, checkPermissao("pagamentos"), sincronizarPagamentos);
router.get("/todos", auth, tenant, exigeAssinatura, checkPermissao("pagamentos"), listarTodosPagamentos);
// Libera acesso SEM pagamento (acesso gratis de qualquer plano): so Administrador. O checkPermissao deriva a
// acao do metodo HTTP (POST = 'criar'), e o Usuario Padrao TEM criar em 'pagamentos' (so nao tem excluir);
// por isso usa o modulo 'configuracoes', que so o perfil Administrador possui.
router.post("/liberar/:id", auth, tenant, exigeAssinatura, checkPermissao("configuracoes"), liberarManual);

module.exports = router;
