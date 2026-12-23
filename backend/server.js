require('dotenv').config()
// JWT_SECRET fraco permite forjar token de qualquer admin: em producao nao sobe; fora dela so avisa.
{
  const segredo = process.env.JWT_SECRET
  const fraco = !segredo || segredo.length < 32 || segredo === 'segredo_super_secreto'
  if (fraco) {
    const msg = 'JWT_SECRET ausente, com menos de 32 caracteres ou igual ao valor de exemplo. Defina um segredo longo e aleatorio no backend/.env.'
    if (process.env.NODE_ENV === 'production') {
      console.error('[seguranca] ' + msg + ' Encerrando.')
      process.exit(1)
    }
    console.warn('[seguranca] ' + msg)
  }
}
const express = require('express')
const cors = require('cors')
const helmet = require('helmet')
const path = require('path')
const { loginLimiter, loginPorContaLimiter, registroLimiter, cnpjLookupLimiter, cepLookupLimiter, sitePedidoLimiter, cartaoAssinaturaLimiter, publicApiLimiter, cadastroPortalLimiter, leituraPortalLimiter, updateCheckLimiter, voucherFalhasLimiters, cupomFalhasLimiter, whatsappWebhookLimiter } = require('./src/middleware/rateLimiters')
const app = express()

// Atras do nginx: confia no primeiro proxy pra obter o IP real do cliente
// (necessario pro rate-limit por IP e pros logs de compliance).
app.set('trust proxy', 1)

// Prevenir crash do processo por erros nao tratados do node-routeros (!empty) e por quedas de socket do
// roteador (VPN caiu, roteador reiniciou): sao esperados e nao justificam derrubar o painel inteiro.
const { erroDeSocketRouterOS } = require('./src/utils/conexaoRouterOS')
function erroNaoFatalRouterOS(err) {
  // Estrito: so se o stack e' da node-routeros (erroDeSocketRouterOS exige isso).
  return erroDeSocketRouterOS(err)
}
process.on('uncaughtException', (err) => {
  if (erroNaoFatalRouterOS(err)) {
    console.warn('RouterOS: erro de conexao/resposta tratado (nao fatal):', (err && (err.code || err.errno || err.message)) || 'desconhecido');
    return;
  }
  console.error('Uncaught Exception:', err);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  if (erroNaoFatalRouterOS(reason)) {
    console.warn('RouterOS: rejeicao tratada (nao fatal):', (reason && (reason.code || reason.errno || reason.message)) || 'desconhecido');
    return;
  }
  // Comportamento do Node: promise rejeitada sem tratamento encerra o processo. Mantido para erros que nao sao do roteador.
  console.error('Unhandled Rejection:', reason);
  process.exit(1);
});

// Middlewares
const auth = require('./src/middleware/auth')
const tenant = require('./src/middleware/tenant')
const exigeAssinatura = require('./src/middleware/assinatura')
const exigeRecurso = require('./src/middleware/recurso')

// Rotas
const authRoutes = require('./src/routes/authRoutes')
const planRoutes = require('./src/routes/planRoutes')
const adminRoutes = require("./routes/admin")
const mikrotikRoutes = require("./src/routes/mikrotikRoutes");
const efiRoutes = require("./src/routes/efiRoutes");
const mercadoPagoRoutes = require("./src/routes/mercadoPagoRoutes");
const planPublicRoutes = require("./src/routes/planPublicRoutes");
const pagamentoRoutes = require("./src/routes/pagamentoRoutes");
const radiusRoutes = require('./src/routes/radiusRoutes');
const dashboardRoutes = require("./src/routes/dashboardRoutes");
const lgpdRoutes = require("./src/routes/lgpdRoutes");
const sessaoRoutes = require("./src/routes/sessaoRoutes");
const whatsappRoutes = require("./src/routes/whatsappRoutes");
const promocaoWhatsappRoutes = require("./src/routes/promocaoWhatsappRoutes");
const atendimentoRoutes = require("./src/routes/atendimentoRoutes");
const { receberWebhook: receberWebhookWhatsapp } = require("./src/controllers/atendimentoController");
const limpezaRoutes = require("./src/routes/limpezaRoutes");
const radiusLogsRoutes = require("./src/routes/radiusLogsRoutes");
const adminUserRoutes = require("./src/routes/adminUserRoutes");
const wireguardRoutes = require("./src/routes/wireguardRoutes");
const portalRoutes = require("./src/routes/portalRoutes");
const portalTemplateRoutes = require("./src/routes/portalTemplateRoutes");
const campanhasRoutes = require("./src/routes/campanhasRoutes");
const campanhasPublicRoutes = require("./src/routes/campanhasPublicRoutes");
const { campanhaAtivaInfo, campanhaJaVista } = require("./src/utils/campanhaAtiva");
const leadRoutes = require("./src/routes/leadRoutes");
const importacaoRoutes = require("./src/routes/importacaoRoutes");
const integracaoRoutes = require("./src/routes/integracaoRoutes");
const complianceRoutes = require("./src/routes/complianceRoutes");
const empresaRoutes = require("./src/routes/empresaRoutes");
const { portalHostDaEmpresa } = require("./src/utils/dominioPortal");
const plataformaRoutes = require("./src/routes/plataformaRoutes");
const empresaConfigRoutes = require("./src/routes/empresaConfigRoutes");
const registroRoutes = require("./src/routes/registroRoutes");
const siteRoutes = require("./src/routes/siteRoutes");
const brandingRoutes = require("./src/routes/brandingRoutes");
const assinaturaRoutes = require("./src/routes/assinaturaRoutes");
const grupoPermissaoRoutes = require("./src/routes/grupoPermissaoRoutes");
const loginPortalRoutes = require("./src/routes/loginPortalRoutes");
const systemBackupRoutes = require("./src/routes/systemBackupRoutes");
const systemUpdateRoutes = require("./src/routes/systemUpdateRoutes");
const logsRoutes = require("./src/routes/logsRoutes");
const db = require("./db");
const somentePrimitivos = require("./src/middleware/somentePrimitivos");
const { detectPortalVendor } = require("./src/utils/portalVendor");
const { normalizarId, normalizarMac, normalizarIp, normalizarSlug, normalizarHost, urlHttpSegura, urlPortalSegura } = require("./src/utils/entradaSegura");
const { salvarContextoPortal } = require("./src/gateways/gatewayLiberacao");
const { paramsDoAp } = require("./src/gateways/intelbrasLogin");

// Rotas exclusivas do servidor principal (OTA updates) - não existem nos servidores de alunos
const fs = require('fs');
const updatePublishRoutes = fs.existsSync(__dirname + '/src/routes/updatePublishRoutes.js') ? require("./src/routes/updatePublishRoutes") : null;
const updateCheckRoutes = fs.existsSync(__dirname + '/src/routes/updateCheckRoutes.js') ? require("./src/routes/updateCheckRoutes") : null;

// Helmet: cabeçalhos de seguranca. CSP fica desligada aqui (a CSP das rotas que
// servem HTML de portal e aplicada especificamente nelas, sem quebrar os portais);
// CORP liberado pra permitir carregar logos/imagens de outra origem.
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  crossOriginEmbedderPolicy: false,
}))

// CORS com allowlist. Origens permitidas via env CORS_ORIGINS (separadas por
// virgula). localhost nao e' mais liberado sozinho: o dev do Vite usa proxy (mesma origem);
// quem precisar lista http://localhost:5173 em CORS_ORIGINS. Requisicoes sem Origin (curl, apps, webhooks
// server-to-server) sao permitidas. Origens cross-site nao listadas nao recebem
// os cabecalhos CORS (o browser bloqueia a leitura); same-origin nunca passa por
// CORS, entao painel/portais no mesmo dominio funcionam normalmente.
const corsAllowlist = (process.env.CORS_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean)
const corsOptions = {
  origin(origin, cb) {
    if (!origin) return cb(null, true)
    // Portal customizado roda em sandbox (origem opaca): o navegador manda Origin "null". Pode ler a API
    // publica como qualquer curl; nao ha cookie de sessao e o token do painel fica fora do alcance dele.
    if (origin === 'null') return cb(null, true)
    if (corsAllowlist.includes(origin)) return cb(null, true)
    return cb(null, false)
  },
}
app.use(cors(corsOptions))
app.use(express.json({ limit: '1mb' }))
// Auditoria do painel: registra (depois da resposta) quem fez acoes sensiveis; ver utils/auditoria.js
app.use('/api', require('./src/utils/auditoria').auditoriaMiddleware)
app.use(require('./src/middleware/hostPortal'))  // dominio proprio de empresa: so o portal (sem login/registro do painel)

// Servir arquivos de campanhas (publicos, com cache de 1 dia)
app.use('/uploads/campanhas',
  express.static(path.join(__dirname, 'uploads', 'campanhas'), {
    maxAge: '1d',
    fallthrough: false,
  })
);

// --- Rate limiting nos endpoints publicos sensiveis (antes dos mounts) ---
app.use('/api/admin/login', loginLimiter, loginPorContaLimiter)         // login admin (routes/admin.js)
app.use('/api/auth/login', loginLimiter, loginPorContaLimiter)          // login admin (authRoutes)
app.get('/api/suporte', publicApiLimiter, require('./src/controllers/suporteController').publico)
app.use('/api/suporte/chat', auth, tenant, require('./src/routes/suporteChatRoutes'))   // chat do balao (qualquer admin logado, mesmo com assinatura vencida)   // balao de suporte (so dados de exibicao)
app.use('/api/login-portal/auth', publicApiLimiter)   // login portal wifi (muitos clientes por IP do estabelecimento)
app.use('/api/site', sitePedidoLimiter)         // pedido de contratacao do site
app.use('/api/registro', registroLimiter)         // registro de empresa
app.use('/api/cep', cepLookupLimiter)             // consulta publica de CEP (BrasilAPI)
app.use('/api/cnpj', cnpjLookupLimiter)           // consulta publica de CNPJ (BrasilAPI)
app.use('/api/pagamentos', publicApiLimiter)      // captive portal (gerar/status/pix-trial/webhook)

// --- Rotas públicas (sem auth) ---
app.use('/api/admin', adminRoutes)          // Login
app.use('/api/auth', authRoutes)            // Auth
app.use("/api/planos-publicos", leituraPortalLimiter, planPublicRoutes);
app.use("/api/pagamentos", pagamentoRoutes);  // Inclui webhook público
app.use("/api/sessao", cadastroPortalLimiter, somentePrimitivos, sessaoRoutes);          // desconectar sessao anterior (CPF + data de nascimento)
app.use("/api/lgpd", cadastroPortalLimiter, somentePrimitivos, lgpdRoutes);             // LGPD login/cadastro são públicos
// Webhook da Evolution (atendimento WhatsApp): publico, autenticado pelo token da URL
app.post("/api/whatsapp-webhook/:token", whatsappWebhookLimiter, receberWebhookWhatsapp);
app.use("/api/assinatura/cartao", cartaoAssinaturaLimiter);
app.use("/api/assinatura/webhook", publicApiLimiter);
app.use("/api/assinatura/planos", publicApiLimiter);
app.use("/api/assinatura", assinaturaRoutes);     // SaaS: assinatura das empresas
app.use("/api/branding/logo", publicApiLimiter);
app.use("/api/branding", brandingRoutes);       // Identidade do site (nome + logo)
app.use("/api/site", siteRoutes);                // Site institucional (pedido de contratação)
app.use("/api/registro", registroRoutes);       // Registro público de empresas
app.use("/api/cep", require("./src/routes/cepRoutes")); // Consulta de CEP (preenche o endereco)
app.use("/api/cnpj", require("./src/routes/cnpjRoutes")); // Consulta de CNPJ (preenche cadastro da empresa)

app.use("/api/public/campanha", leituraPortalLimiter, campanhasPublicRoutes);

// Rota pública para login do portal Lead (sem auth)
const { leadLogin, capturaPassiva, cadastroCliente } = require("./src/controllers/leadController");
app.post("/api/lead-portal/login", cadastroPortalLimiter, somentePrimitivos, leadLogin);
const celularPortal = require("./src/controllers/celularPortalController");
app.get("/api/celular-portal/:id", leituraPortalLimiter, celularPortal.getConfig);
app.post("/api/celular-portal/codigo", cadastroPortalLimiter, somentePrimitivos, celularPortal.enviarCodigo);
app.post("/api/celular-portal/entrar", cadastroPortalLimiter, somentePrimitivos, celularPortal.entrar);
app.post("/api/lead-portal/passivo", cadastroPortalLimiter, somentePrimitivos, capturaPassiva);
app.post("/api/clientes/cadastro", cadastroPortalLimiter, somentePrimitivos, cadastroCliente);

// Rota pública: resgate de voucher no portal (limite de falhas por IP/MAC contra forca bruta)
app.post("/api/cupom-portal/validar", leituraPortalLimiter, somentePrimitivos, cupomFalhasLimiter, require("./src/controllers/cuponsController").validarPublico);
app.post("/api/voucher-portal/resgatar", cadastroPortalLimiter, somentePrimitivos, ...voucherFalhasLimiters, require("./src/controllers/voucherController").resgatar);

// Rota pública para login do portal Wifi/Radius
app.use("/api/login-portal", somentePrimitivos, loginPortalRoutes);

// --- Rotas protegidas (auth + tenant + permissão) ---
const checkPermissao = require('./src/middleware/checkPermissao');

// Downloads/previews abertos via window.open (sem header Authorization): usam
// token de download curto (purpose='download', 120s) emitido por rota protegida.
// Registrados ANTES dos mounts /api/leads e /api/portais pra casar primeiro.
const { issueDownloadToken, verifyDownloadToken, MODULOS_DOWNLOAD } = require('./src/middleware/downloadToken');
const leadCtrlDl = require('./src/controllers/leadController');
const portalCtrlDl = require('./src/controllers/portalController');
// O token so e emitido a quem tem permissao (e assinatura valida) no modulo pedido em ?para=.
app.get('/api/auth/download-token', auth, tenant, exigeAssinatura, (req, res, next) => {
  if (!MODULOS_DOWNLOAD.includes(String(req.query.para || ''))) {
    return res.status(400).json({ error: 'Modulo de download invalido' });
  }
  const modulo = String(req.query.para);
  // Token de leads so serve a exportacoes (leads/lgpd): so Administrador (configuracoes),
  // nao o Usuario Padrao que tem apenas leads.ver.
  if (modulo === 'leads') {
    return checkPermissao('configuracoes')(req, res, () => checkPermissao('leads')(req, res, next));
  }
  return checkPermissao(modulo)(req, res, next);
}, issueDownloadToken);
app.get('/api/leads/export', verifyDownloadToken('leads'), checkPermissao('configuracoes'), exigeRecurso('exportacao'), leadCtrlDl.exportarLeadsCSV);
app.get('/api/leads/export-contatos', verifyDownloadToken('leads'), checkPermissao('configuracoes'), exigeRecurso('exportacao'), leadCtrlDl.exportarContatos);
app.get('/api/lgpd/export', verifyDownloadToken('leads'), checkPermissao('configuracoes'), require('./src/controllers/lgpdController').exportarLgpdCSV);
app.get('/api/lgpd/export-contatos', verifyDownloadToken('leads'), checkPermissao('configuracoes'), exigeRecurso('exportacao'), require('./src/controllers/lgpdController').exportarContatosLgpd);
app.get('/api/portais/:id/preview', verifyDownloadToken('portais'), portalCtrlDl.previewPortal);

app.use('/api/planos', auth, tenant, exigeAssinatura, checkPermissao('planos'), planRoutes)
app.use("/api/mikrotiks", auth, tenant, exigeAssinatura, checkPermissao('mikrotiks'), mikrotikRoutes);
app.use("/api/efi", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), efiRoutes);
app.use("/api/config-mercadopago", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), mercadoPagoRoutes);
app.use('/api/radius', auth, tenant, exigeAssinatura, radiusRoutes);
app.use("/api/dashboard", auth, tenant, exigeAssinatura, checkPermissao('dashboard'), dashboardRoutes);
app.use("/api/whatsapp", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), exigeRecurso('whatsapp'), whatsappRoutes);
app.use("/api/cupons", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), require("./src/routes/cuponsRoutes"));
app.use("/api/vouchers", auth, tenant, exigeAssinatura, checkPermissao('portais'), require("./src/routes/voucherRoutes"));
app.use("/api/atendimento", auth, tenant, exigeAssinatura, atendimentoRoutes.permissaoLeads, exigeRecurso('whatsapp'), atendimentoRoutes);
app.use("/api/avisos-operacionais", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), exigeRecurso('whatsapp'), require("./src/routes/avisoOperacionalRoutes"));
app.use("/api/promocoes-whatsapp", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), exigeRecurso('whatsapp'), promocaoWhatsappRoutes);
app.use("/api/alertas-equipamentos", auth, tenant, exigeAssinatura, checkPermissao('mikrotiks'), exigeRecurso('whatsapp'), require("./src/routes/alertaEquipamentosRoutes"));
app.use("/api/auditoria", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), require("./src/routes/auditoriaRoutes"));
app.use("/api/limpeza", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), limpezaRoutes);
// Exportacao dos logs RADIUS (dados pessoais em massa): so Administrador.
app.use("/api/radius-logs/export", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'));
app.use("/api/radius-logs", auth, tenant, exigeAssinatura, checkPermissao('sessoeslog'), radiusLogsRoutes);
app.use("/api/admins", auth, tenant, exigeAssinatura, checkPermissao('usuarios'), adminUserRoutes);
app.use("/api/wireguard", auth, tenant, exigeAssinatura, checkPermissao('vpn'), wireguardRoutes);
app.use("/api/portais", auth, tenant, exigeAssinatura, checkPermissao('portais'), portalRoutes);
// Dominio proprio fica OCULTO das empresas por enquanto: so o dono da plataforma usa (funcao pausada).
app.use("/api/dominio", auth, tenant, exigeAssinatura, require('./src/middleware/exigeDonoPlataforma'), require("./src/routes/dominioRoutes"));
app.use("/api/campanhas", auth, tenant, exigeAssinatura, checkPermissao('portais'), exigeRecurso('campanhas'), campanhasRoutes);
app.use("/api/portal-templates", auth, tenant, exigeAssinatura, checkPermissao('portais'), portalTemplateRoutes);
app.use("/api/leads", auth, tenant, exigeAssinatura, checkPermissao('leads'), leadRoutes);
app.use("/api/clientes-import", auth, tenant, exigeAssinatura, checkPermissao('leads'), importacaoRoutes);
app.use("/api/integracoes", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), integracaoRoutes);
app.use("/api/compliance", auth, tenant, exigeAssinatura, checkPermissao('compliance'), complianceRoutes);
app.use("/api/empresa-config", auth, tenant, exigeAssinatura, checkPermissao('configuracoes'), empresaConfigRoutes);

// Rota pública: config visual do portal (sem auth)
const portalCtrl = require("./src/controllers/portalController");
app.get("/api/portal-config/:tipo", leituraPortalLimiter, portalCtrl.getPortalConfig);
app.get("/api/portal-menu/:id", leituraPortalLimiter, portalCtrl.getPortalMenu);

// --- Rotas super admin ---
app.use("/api/empresas", empresaRoutes);  // Auth + authorize interno
app.use("/api/plataforma", plataformaRoutes);  // /eu (auth); /donos so o dono
app.use("/api/grupos-permissao", grupoPermissaoRoutes); // Auth + authorize interno
app.use("/api/system-backup", systemBackupRoutes);
app.use("/api/system-update", systemUpdateRoutes);
app.use("/api/logs", logsRoutes);
if (updatePublishRoutes) app.use("/api/update-publish", updatePublishRoutes);
if (updateCheckRoutes) app.use("/api/updates", updateCheckLimiter, updateCheckRoutes);

// Endpoint público: serve login.html para MikroTik baixar via /tool/fetch
// Este HTML é salvo como hotspot/login.html no MikroTik
// O RouterOS substitui $(mac), $(ip), $(username) etc antes de servir ao cliente
app.get("/api/hotspot-login/:mikrotikId", async (req, res) => {
  const mikrotikId = normalizarId(req.params.mikrotikId);
  if (!mikrotikId) return res.status(400).send("<h1>Hotspot invalido</h1>");
  try {
    const [[mikrotik]] = await db.execute(
      `SELECT m.empresa_id, e.slug AS empresa_slug FROM mikrotiks m
       LEFT JOIN empresas e ON m.empresa_id = e.id WHERE m.id = ?`,
      [mikrotikId]
    );
    const empresaId = normalizarId(mikrotik?.empresa_id) || '';
    const empresaSlug = normalizarSlug(mikrotik?.empresa_slug || 'default');
    const systemDomain = normalizarHost(process.env.SYSTEM_DOMAIN || req.hostname);
    // Dominio proprio da empresa (se ativo e o plano inclui); senao o da plataforma. O roteador continua baixando este HTML da plataforma.
    const portalHost = normalizarHost(await portalHostDaEmpresa(mikrotik?.empresa_id).catch(() => systemDomain)) || systemDomain;
    const portalUrl = `https://${portalHost}/hotspot/redirect/${mikrotikId}`;
    const fullUrl = `${portalUrl}?mac=$(mac)&ip=$(ip)&mikrotik_id=${mikrotikId}&empresa_id=${empresaId}&empresa=${empresaSlug}`;

    // HTML no padrão MikroTik hotspot login.html
    // $(mac), $(ip), $(username), $(link-login), $(link-orig) são variáveis do RouterOS
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="pragma" content="no-cache">
  <meta http-equiv="expires" content="-1">
  <title>Hotspot Login</title>
  <style>
    body { background: #0f111a; color: #fff; font-family: -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .box { text-align: center; padding: 40px; max-width: 400px; }
    .spinner { width: 40px; height: 40px; border: 4px solid #333; border-top: 4px solid #3b82f6; border-radius: 50%; animation: spin 1s linear infinite; margin: 0 auto 20px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    a { color: #3b82f6; }
    .info { font-size: 12px; color: #666; margin-top: 15px; }
  </style>
  <script>
    // Se ja tem username = usuario ja autenticou, ir para status
    var params = new URLSearchParams(window.location.search);
    if (params.has("username") && params.get("username") !== "") {
      window.location.href = "/status";
    } else {
      // Redirect para o portal da empresa
      setTimeout(function() {
        window.location.href = "${fullUrl}";
      }, 1500);
    }
  </script>
</head>
<body>
  <div class="box">
    <div class="spinner"></div>
    <h2>Conectando...</h2>
    <p>Redirecionando para o portal de acesso</p>
    <p class="info">MAC: $(mac) | IP: $(ip)</p>
    <p class="info">Se nao for redirecionado, <a href="${fullUrl}">clique aqui</a></p>
  </div>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-store");
    res.send(html);
  } catch (err) {
    res.status(500).send("<h1>Erro</h1>");
  }
});

// Endpoint público: serve error.html para MikroTik baixar via /tool/fetch.
// O MikroTik mostra esta página quando o RADIUS recusa o login (ex.: franquia de tempo esgotada)
// ou o login falha; em vez da página padrão, explica e leva o cliente de volta ao portal.
app.get("/api/hotspot-erro/:mikrotikId", async (req, res) => {
  const mikrotikId = normalizarId(req.params.mikrotikId);
  if (!mikrotikId) return res.status(400).send("<h1>Hotspot invalido</h1>");
  try {
    const [[mikrotik]] = await db.execute(
      `SELECT m.empresa_id, e.slug AS empresa_slug FROM mikrotiks m
       LEFT JOIN empresas e ON m.empresa_id = e.id WHERE m.id = ?`,
      [mikrotikId]
    );
    const empresaId = normalizarId(mikrotik?.empresa_id) || '';
    const empresaSlug = normalizarSlug(mikrotik?.empresa_slug || 'default');
    const systemDomain = normalizarHost(process.env.SYSTEM_DOMAIN || req.hostname);
    const portalHost = normalizarHost(await portalHostDaEmpresa(mikrotik?.empresa_id).catch(() => systemDomain)) || systemDomain;
    const fullUrl = `https://${portalHost}/hotspot/redirect/${mikrotikId}?mac=$(mac)&ip=$(ip)&mikrotik_id=${mikrotikId}&empresa_id=${empresaId}&empresa=${empresaSlug}`;

    // $(error) e' preenchido pelo RouterOS (texto do motivo); fica em <pre> para nao virar HTML.
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="pragma" content="no-cache">
  <meta http-equiv="expires" content="-1">
  <meta http-equiv="refresh" content="6;url=${fullUrl}">
  <title>Acesso Wi-Fi</title>
  <style>
    body { background: #0f111a; color: #fff; font-family: -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
    .box { text-align: center; max-width: 400px; }
    .btn { display: inline-block; margin-top: 18px; padding: 12px 24px; background: #3b82f6; color: #fff; border-radius: 10px; text-decoration: none; font-weight: 600; }
    pre { white-space: pre-wrap; color: #94a3b8; font-size: 12px; margin-top: 14px; }
  </style>
</head>
<body>
  <div class="box">
    <h2>Nao foi possivel conectar</h2>
    <p>Seu tempo de acesso pode ter acabado ou o login nao foi aceito. Voce sera levado de volta ao portal para conectar de novo.</p>
    <a class="btn" href="${fullUrl}">Voltar ao portal</a>
    <pre>$(error)</pre>
  </div>
</body>
</html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-store");
    res.send(html);
  } catch (err) {
    res.status(500).send("<h1>Erro</h1>");
  }
});

// Endpoint público: serve status.html para MikroTik baixar via /tool/fetch
// O RouterOS substitui $(username), $(ip), $(uptime), $(bytes-in-nice), etc
app.get("/api/hotspot-status/:mikrotikId", async (req, res) => {
  try {
    // Logo da empresa dona do equipamento no lugar do icone (URL absoluta: a pagina e' servida pelo roteador).
    // Sem logo, sem SYSTEM_DOMAIN ou com qualquer erro, fica o icone de Wi-Fi.
    const iconeWifi = '<div class="icone"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg></div>';
    let iconeHtml = iconeWifi;
    // Acesso gratis do PIX: o cliente cai nesta pagina em vez de voltar ao pagamento. Com o dominio da plataforma
    // a pagina leva (sozinha, 1 vez) para /retomar, que devolve o cliente ao PIX; sem dominio nao ha como.
    const midRetomar = normalizarId(req.params.mikrotikId);
    const dominioRetomar = normalizarHost(process.env.SYSTEM_DOMAIN || "").replace(/:\d+$/, "");
    const urlRetomar = midRetomar && dominioRetomar ? `https://${dominioRetomar}/retomar?mikrotik_id=${midRetomar}&mac=$(mac)&ip=$(ip)` : "";
    try {
      const mid = normalizarId(req.params.mikrotikId);
      const dominio = normalizarHost(process.env.SYSTEM_DOMAIN || "").replace(/:\d+$/, "");
      if (mid && dominio) {
        const [[lg]] = await db.execute("SELECT e.logo_url FROM mikrotiks m JOIN empresas e ON e.id = m.empresa_id WHERE m.id = ?", [mid]);
        const caminho = lg && lg.logo_url;
        if (typeof caminho === "string" && /^\/uploads\/logos\/[A-Za-z0-9._-]+$/.test(caminho)) {
          const fallback = iconeWifi.replace(/"/g, "&quot;");
          iconeHtml = `<div class="logo-empresa"><img src="https://${dominio}${caminho}" alt="" onerror="this.parentNode.outerHTML='${fallback.replace(/'/g, "&#39;")}'"></div>`;
        }
      }
    } catch { /* fica o icone */ }
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta http-equiv="pragma" content="no-cache">
  <meta http-equiv="expires" content="-1">
  $(if refresh-timeout)<meta http-equiv="refresh" content="$(refresh-timeout-secs)">$(endif)
  <title>Status - Hotspot</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body {
      background: #0a1520; color: #e6edf5;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      min-height: 100vh; padding: 16px 16px calc(16px + env(safe-area-inset-bottom));
      display: flex; justify-content: center; align-items: flex-start;
    }
    .card {
      width: 100%; max-width: 420px; background: #101e2c; border: 1px solid #1d3145;
      border-radius: 22px; overflow: hidden; box-shadow: 0 18px 50px rgba(0,0,0,0.45);
    }
    .hero {
      text-align: center; padding: 28px 20px 22px;
      background: radial-gradient(120% 90% at 50% 0%, #1a5fd1 0%, #123a78 55%, #101e2c 100%);
    }
    .icone {
      width: 60px; height: 60px; border-radius: 50%; margin: 0 auto 14px;
      background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.28);
      display: flex; align-items: center; justify-content: center;
    }
    .logo-empresa {
      width: 76px; height: 76px; border-radius: 20px; margin: 0 auto 14px; padding: 8px;
      background: #fff; box-shadow: 0 6px 18px rgba(0,0,0,0.3);
      display: flex; align-items: center; justify-content: center;
    }
    .logo-empresa img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
    .hero h1 { font-size: 22px; font-weight: 700; color: #fff; letter-spacing: -0.2px; }
    .usuario { font-size: 13px; color: #b9cdea; margin-top: 4px; word-break: break-all; }
    .online {
      display: inline-flex; align-items: center; gap: 7px; margin-top: 12px; padding: 5px 13px;
      border-radius: 999px; font-size: 12px; font-weight: 600; color: #7ef0c0;
      background: rgba(16,185,129,0.16); border: 1px solid rgba(52,211,153,0.35);
    }
    .ponto { width: 8px; height: 8px; border-radius: 50%; background: #34d399; animation: pulsa 2s infinite; }
    @keyframes pulsa { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
    .corpo { padding: 18px 18px 20px; }
    .tempo {
      text-align: center; padding: 18px 12px; border-radius: 16px;
      background: linear-gradient(180deg, #16293b, #122334); border: 1px solid #23394f;
    }
    .rotulo { font-size: 11px; letter-spacing: 0.8px; text-transform: uppercase; color: #7f94ab; }
    .tempo .valor { font-size: 40px; line-height: 1.1; font-weight: 800; color: #ffb35c; margin-top: 6px; letter-spacing: -0.5px; }
    .tempo .valor.verde { color: #4be0a8; }
    .tres { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
    .mini { background: #0d1a27; border: 1px solid #1d3145; border-radius: 14px; padding: 12px 6px; text-align: center; }
    .mini .rotulo { font-size: 10px; }
    .mini .v { font-size: 15px; font-weight: 700; margin-top: 5px; color: #f2f6fb; word-break: break-word; }
    .mini .v.azul { color: #6db3ff; }
    details { margin-top: 12px; background: #0d1a27; border: 1px solid #1d3145; border-radius: 14px; }
    summary { list-style: none; cursor: pointer; padding: 13px 14px; font-size: 13px; color: #9fb2c7; display: flex; justify-content: space-between; align-items: center; }
    summary::-webkit-details-marker { display: none; }
    summary:after { content: '\\25BE'; color: #6b8198; }
    details[open] summary:after { content: '\\25B4'; }
    .linhas { padding: 0 14px 6px; }
    .linha { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid #172a3c; font-size: 13px; }
    .linha .k { color: #7f94ab; }
    .linha .d { color: #e6edf5; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12.5px; text-align: right; }
    .sair {
      display: block; width: 100%; margin-top: 16px; padding: 14px; border-radius: 14px;
      background: transparent; color: #ff8d8d; border: 1px solid #7a2e35;
      font-size: 14px; font-weight: 600; cursor: pointer;
    }
    .sair:active { background: rgba(220,38,38,0.14); }
    .rodape { text-align: center; margin-top: 14px; font-size: 11px; color: #5d7389; }
    $(if refresh-timeout).barra { height: 3px; background: #1a2d40; border-radius: 2px; margin-top: 16px; overflow: hidden; }
    .barra-enche { height: 100%; background: linear-gradient(90deg, #1a6dff, #6db3ff); animation: enche $(refresh-timeout-secs)s linear infinite; }
    @keyframes enche { from { width: 0%; } to { width: 100%; } }
    $(endif)
  </style>
  <script>
    $(if advert-pending == 'yes')
    function openAdvert() {
      window.open('$(link-advert)', 'hotspot_advert', '');
    }
    $(endif)
    function doLogout() {
      if (window.name == 'hotspot_status') {
        window.open('$(link-logout)', 'hotspot_logout', 'toolbar=0,location=0,status=0,menubar=0,resizable=1,width=300,height=200');
        window.close();
        return false;
      }
      return true;
    }
    // Acesso gratis do PIX (usuario pixfree_...): leva o cliente de volta ao pagamento, 1 vez por aba.
    var URL_RETOMAR = '${urlRetomar}';
    function retomaPix() {
      var u = '$(username)';
      if (!URL_RETOMAR || u.indexOf('pixfree_') === -1) return;
      var card = document.getElementById('retomar');
      if (card) card.style.display = 'block';
      try {
        if (!window.sessionStorage.getItem('retomou_pix')) {
          window.sessionStorage.setItem('retomou_pix', '1');
          window.location.replace(URL_RETOMAR);
        }
      } catch (e) { /* sem storage: so o botao */ }
    }
    // Mostra o usuario de forma amigavel: tira o prefixo e<empresa>_, formata telefone e mascara CPF.
    function ajustaUsuario() {
      var el = document.getElementById('usuario');
      if (!el) return;
      var u = (el.textContent || '').replace(/^\s+|\s+$/g, '').replace(/^e[0-9]+_/, '');
      var m;
      if ((m = /^55([0-9]{2})([0-9]{4,5})([0-9]{4})$/.exec(u))) u = '+55 (' + m[1] + ') ' + m[2] + '-' + m[3];
      else if ((m = /^([0-9]{3})[0-9]{6}([0-9]{2})$/.exec(u))) u = m[1] + '.***.***-' + m[2];
      el.textContent = u;
    }
  </script>
</head>
<body onload="ajustaUsuario();retomaPix();$(if advert-pending == 'yes')openAdvert()$(endif)">
  <div class="card">
    <div class="hero">
      ${iconeHtml}
      $(if login-by == 'trial')
        <h1>Acesso de teste</h1>
      $(else)
        <h1>Voc&ecirc; est&aacute; conectado</h1>
      $(endif)
      $(if login-by != 'mac')
        $(if login-by != 'trial')
        <div class="usuario" id="usuario">$(username)</div>
        $(endif)
      $(endif)
      <div class="online"><span class="ponto"></span>Online</div>
    </div>

    <div class="corpo">
      <div id="retomar" style="display:none;margin-bottom:14px;padding:14px;border-radius:14px;background:#12304f;border:1px solid #2f6fb5;text-align:center;">
        <div style="font-size:13px;color:#cfe3fb;margin-bottom:10px;">Voc&ecirc; est&aacute; com internet liberada por alguns minutos. Volte para concluir o pagamento do PIX.</div>
        <a href="${urlRetomar}" style="display:block;padding:12px;border-radius:12px;background:#1a5fd1;color:#fff;font-weight:700;text-decoration:none;">Voltar ao pagamento</a>
      </div>
      $(if session-time-left)
      <div class="tempo">
        <div class="rotulo">Tempo restante</div>
        <div class="valor">$(session-time-left)</div>
      </div>
      $(else)
      <div class="tempo">
        <div class="rotulo">Tempo conectado</div>
        <div class="valor verde">$(uptime)</div>
      </div>
      $(endif)

      <div class="tres">
        <div class="mini"><div class="rotulo">Online h&aacute;</div><div class="v">$(uptime)</div></div>
        <div class="mini"><div class="rotulo">&darr; Baixou</div><div class="v azul">$(bytes-out-nice)</div></div>
        <div class="mini"><div class="rotulo">&uarr; Enviou</div><div class="v">$(bytes-in-nice)</div></div>
      </div>

      <details>
        <summary>Dados da conex&atilde;o</summary>
        <div class="linhas">
          <div class="linha"><span class="k">Endere&ccedil;o IP</span><span class="d">$(ip)</span></div>
          <div class="linha"><span class="k">MAC</span><span class="d">$(mac)</span></div>
          $(if blocked == 'yes')
          <div class="linha"><span class="k">Status</span><span class="d"><a href="$(link-advert)" target="hotspot_advert" style="color:#ffb35c;text-decoration:none;">Publicidade pendente</a></span></div>
          $(elif refresh-timeout)
          <div class="linha"><span class="k">Atualiza em</span><span class="d">$(refresh-timeout)</span></div>
          $(endif)
        </div>
      </details>

      $(if login-by-mac != 'yes')
      <form action="$(link-logout)" name="logout" onsubmit="return doLogout()">
        <button type="submit" class="sair">Desconectar</button>
      </form>
      $(endif)

      $(if refresh-timeout)
      <div class="barra"><div class="barra-enche"></div></div>
      $(endif)

      <div class="rodape">Hotspot WiFi &bull; Protegido por LGPD</div>
    </div>
  </div>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-store");
    res.send(html);
  } catch (err) {
    res.status(500).send("<h1>Erro</h1>");
  }
});

// Endpoint público: redirect dinâmico do captive portal
app.get("/hotspot/redirect/:mikrotikId", async (req, res) => {
  const mikrotikId = normalizarId(req.params.mikrotikId);
  if (!mikrotikId) return res.status(400).send("<h1>Hotspot invalido</h1>");
  // Normaliza os params por vendor (MikroTik: mac/ip; Omada: clientMac/apMac;
  // UniFi: id/ap). Sem o tipo do gateway ainda -> deteccao por parametro.
  let portalCtx = detectPortalVendor(req.query);
  // mac/ip vem da query (publica) e sao refletidos no HTML do portal: so formatos validos passam.
  let mac = normalizarMac(portalCtx.mac);
  let ip = normalizarIp(portalCtx.ip);

  try {
    // Busca MikroTik com dados da empresa
    const [[mikrotik]] = await db.execute(
      `SELECT m.*, e.slug AS empresa_slug, e.id AS eid
       FROM mikrotiks m
       LEFT JOIN empresas e ON m.empresa_id = e.id
       WHERE m.id = ?`,
      [mikrotikId]
    );
    if (!mikrotik || !mikrotik.portal_id) {
      return res.status(404).send("<h1>Portal não configurado para este hotspot</h1>");
    }

    // Com o gateway carregado, o `tipo` e' autoritativo: re-normaliza o MAC/IP
    // pelo vendor correto (cobre o caso do param nao bater a heuristica).
    if (mikrotik.tipo && mikrotik.tipo !== portalCtx.vendor) {
      portalCtx = detectPortalVendor(req.query, { tipo: mikrotik.tipo });
      mac = normalizarMac(portalCtx.mac);
      ip = normalizarIp(portalCtx.ip);
    }

    // Gateway nao-MikroTik: persiste o contexto do redirect (apMac, ssidName,
    // target/targetPort, redirectUrl...). Sem isso o authorize na liberacao
    // (Omada extPortal/auth, browserauth, UniFi authorize-guest) e' impossivel
    // — os params so existem AQUI, minutos antes do cliente concluir o fluxo.
    if (mikrotik.tipo && mikrotik.tipo !== "mikrotik") {
      salvarContextoPortal(portalCtx, { mikrotikId: mikrotik.id, empresaId: mikrotik.empresa_id })
        .catch((e) => console.warn("[redirect] salvarContextoPortal:", e.message));
    }

    const [[portal]] = await db.execute("SELECT * FROM portais WHERE id = ?", [mikrotik.portal_id]);
    if (!portal) {
      return res.status(404).send("<h1>Portal não encontrado</h1>");
    }

    const empresaId = normalizarId(mikrotik.empresa_id) || '';
    const empresaSlug = normalizarSlug(mikrotik.empresa_slug || 'default');

    // Pré-portal: se o portal tem campanha ativa e usuario ainda nao viu, redireciona
    // Frequencia 'sessao'/'diaria': o player grava o cookie cv_<campanha> e o cliente nao ve a campanha de novo.
    const campanhaInfo = portal.campanha_ativa_id && req.query.campanha_vista !== '1'
      ? await campanhaAtivaInfo(portal.id)
      : null;
    if (campanhaInfo && !(campanhaInfo.frequencia !== 'sempre' && campanhaJaVista(req.headers.cookie, campanhaInfo.id))) {
      // Intelbras: leva os parametros do pedido do AP (redirect_uri/user_hash...) na ida e volta da
      // campanha; sem isso a volta chega sem eles e o login final nao tem como autenticar no AP.
      const extrasAp = mikrotik.tipo === 'intelbras' ? paramsDoAp(req.query) : {};
      const qs = new URLSearchParams({
        ...extrasAp,
        mac: mac || '',
        ip: ip || '',
        mikrotik_id: mikrotikId,
        empresa_id: empresaId,
        empresa: empresaSlug,
      }).toString();
      return res.redirect(302, `/campanha/${portal.id}?${qs}`);
    }

    const params = `mac=${encodeURIComponent(mac || "")}&ip=${encodeURIComponent(ip || "")}&mikrotik_id=${mikrotikId}&empresa_id=${empresaId}&empresa=${empresaSlug}`;

    if (portal.tipo === "custom" && portal.html_content) {
      let html = portal.html_content
        .replace(/\$\(mac\)/g, mac || "")
        .replace(/\$\(ip\)/g, ip || "")
        .replace(/\$\(mikrotik_id\)/g, mikrotikId)
        .replace(/\$\(empresa_id\)/g, empresaId)
        .replace(/\$\(empresa\)/g, empresaSlug);

      // Injetar CSS customizado se existir
      if (portal.custom_css) {
        html = html.replace('</head>', `<style>${portal.custom_css}</style></head>`);
      }

      res.setHeader("Content-Type", "text/html");
      // CSP basica pra HTML de portal (conteudo controlado pelo tenant): impede
      // enquadramento (clickjacking) e nosniff. Mantem inline pra nao quebrar os
      // portais existentes que dependem de <script>/<style> embutidos.
      // `sandbox`: o script do portal roda em origem opaca e nao le o token do painel (ver utils/cspPortal.js).
      res.setHeader("Content-Security-Policy", require("./src/utils/cspPortal").cspPortalCustom());
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.send(html);
    }

    if (portal.url_redirect && urlPortalSegura(portal.url_redirect)) {
      const separator = portal.url_redirect.includes("?") ? "&" : "?";
      return res.redirect(`${portal.url_redirect}${separator}${params}`);
    }

    res.status(400).send("<h1>Portal sem configuração de redirect</h1>");
  } catch (err) {
    console.error("Erro no redirect do captive portal:", err);
    res.status(500).send("<h1>Erro interno</h1>");
  }
});


const cron = require('node-cron');
const syncConnectionLogs = require('./src/jobs/syncConnectionLogs');
const limpaSessoesOrfas = require('./src/jobs/limpaSessoesOrfas');
const verificaExpiracoes = require('./src/jobs/verificaExpiracoes');

// Sincronizar logs de conexão do RADIUS (Marco Civil) a cada 5 minutos
cron.schedule('*/5 * * * *', () => {
  console.log('[CRON] Iniciando syncConnectionLogs...');
  syncConnectionLogs().catch(err => console.error('[CRON] Erro:', err));
});

// Sincronizar nomes dos APs via API do controller Omada (gateways com API de
// captura configurada em Ações → API Omada) a cada 6 horas
const { sincronizarTodosOmada } = require('./src/services/omadaApNames');
let omadaEmExecucao = false;  // trava: controller lento nao empilha rodadas
cron.schedule('20 */6 * * *', () => {
  if (omadaEmExecucao) return;
  omadaEmExecucao = true;
  sincronizarTodosOmada()
    .catch(err => console.error('[CRON] Erro sincronizarTodosOmada:', err))
    .finally(() => { omadaEmExecucao = false; });
});

// Fechar sessoes orfas do radacct a cada 5 minutos (destrava Simultaneous-Use=1)
cron.schedule('*/5 * * * *', () => {
  limpaSessoesOrfas().catch(err => console.error('[CRON] Erro limpaSessoesOrfas:', err));
});

// Expirar pagamentos vencidos (marca 'expirado' por id e remove o acesso so se o cliente nao tem outro
// pagamento vigente nem saldo no RADIUS) + limpar acessos temporarios pix. Trava emExecucao dentro do job.
cron.schedule('*/5 * * * *', () => {
  verificaExpiracoes().catch(err => console.error('[CRON] Erro verificaExpiracoes:', err));
});

// Polling de sessoes UniFi -> connection_logs (Marco Civil). O accounting RADIUS
// do UniFi nao e' confiavel; sem este job, gateways UniFi ficam sem compliance e
// o UnifiDriver calcula saldo errado. No-op barato quando nao ha gateway unifi.
const verificaAssinaturas = require('./src/jobs/verificaAssinaturas');
// Assinaturas SaaS: marca vencidas e avisa por WhatsApp (D-3 / vencimento)
cron.schedule('0 * * * *', () => {
  verificaAssinaturas().catch(err => console.error('[CRON] Erro verificaAssinaturas:', err));
});

const syncUnifiSessions = require('./src/jobs/syncUnifiSessions');
cron.schedule('*/5 * * * *', () => {
  syncUnifiSessions().catch(err => console.error('[CRON] Erro syncUnifiSessions:', err));
});

// Importacao automatica de clientes do SGP (empresas com "sincronizar automaticamente"
// ligado em Integracoes > SGP). Roda de hora em hora e so importa quem esta no prazo.
const syncSgp = require('./src/jobs/syncSgp');
cron.schedule('10 * * * *', () => {
  syncSgp().catch(err => console.error('[CRON] Erro syncSgp:', err.message));
});

// Promocoes por WhatsApp: fila com intervalo entre mensagens (1 envio por empresa por rodada)
const enviaPromocoes = require('./src/jobs/enviaPromocoes');
cron.schedule('* * * * *', () => {
  enviaPromocoes().catch(err => console.error('[CRON] Erro enviaPromocoes:', err.message));
});

// Atendimento WhatsApp: mensagens agendadas e lembretes de retorno
const processaAgendadas = require('./src/jobs/processaAgendadas');
cron.schedule('* * * * *', () => {
  processaAgendadas().catch(err => console.error('[CRON] Erro processaAgendadas:', err.message));
});

// Aviso "seu tempo esta acabando" por WhatsApp (so empresas que ligaram; desligado por padrao)
const avisaExpiracao = require('./src/jobs/avisaExpiracao');
cron.schedule('*/2 * * * *', () => {
  avisaExpiracao().catch(err => console.error('[CRON] Erro avisaExpiracao:', err.message));
});

// Expurgo de midia do atendimento WhatsApp (MIDIA_RETENCAO_DIAS, padrao 90; 0 desliga), todo dia 03:30
const expurgaMidia = require('./src/jobs/expurgaMidia');
cron.schedule('30 3 * * *', () => {
  expurgaMidia().catch(err => console.error('[CRON] Erro expurgaMidia:', err.message));
});

// Alerta de equipamento offline por WhatsApp (so empresas que ligaram; desligado por padrao)
const alertaEquipamentos = require('./src/jobs/alertaEquipamentos');
cron.schedule('*/5 * * * *', () => {
  alertaEquipamentos().catch(err => console.error('[CRON] Erro alertaEquipamentos:', err.message));
});

// Aviso ao proprietario de cliente esperando no chat (so empresas que ligaram; desligado por padrao)
const alertaEspera = require('./src/jobs/alertaEspera');
cron.schedule('*/2 * * * *', () => {
  alertaEspera().catch(err => console.error('[CRON] Erro alertaEspera:', err.message));
});

// Agradecimento pos-compra por WhatsApp (so empresas que ligaram; desligado por padrao)
const posCompra = require('./src/jobs/posCompra');
cron.schedule('*/10 * * * *', () => {
  posCompra().catch(err => console.error('[CRON] Erro posCompra:', err.message));
});

// Lembrete de renovacao por WhatsApp (so empresas que ligaram; desligado por padrao)
const renovacaoWhatsapp = require('./src/jobs/renovacaoWhatsapp');
cron.schedule('17 * * * *', () => {
  renovacaoWhatsapp().catch(err => console.error('[CRON] Erro renovacaoWhatsapp:', err.message));
});

// Avisos de manutencao programada por WhatsApp (so quando ha manutencao agendada com "avisar clientes")
const manutencoes = require('./src/jobs/manutencoes');
cron.schedule('*/5 * * * *', () => {
  manutencoes().catch(err => console.error('[CRON] Erro manutencoes:', err.message));
});

// Boas-vindas (e lembrete de ativacao) por WhatsApp a empresas novas, pela instancia da plataforma
const boasVindasJob = require('./src/jobs/boasVindas');
cron.schedule('*/10 * * * *', () => {
  boasVindasJob().catch(err => console.error('[CRON] Erro boasVindas:', err.message));
});

// --- Tela de emergencia (SEM auth) ---
app.get('/emergency', (req, res) => {
  res.sendFile(path.join(__dirname, 'src/views/emergency.html'));
});
const systemBackupCtrl = require('./src/controllers/systemBackupController');
const authorizeEmergency = require('./src/middleware/authorize');
// Backup/restauracao sao do dono da plataforma, como em /api/system-backup (antes bastava ser super_admin).
const exigeDonoEmergency = require('./src/middleware/exigeDonoPlataforma');
app.get('/api/emergency/backups', auth, authorizeEmergency('super_admin'), exigeDonoEmergency, systemBackupCtrl.listarBackups);
app.post('/api/emergency/backup', auth, authorizeEmergency('super_admin'), exigeDonoEmergency, systemBackupCtrl.criarBackup);
app.post('/api/emergency/restore/:id', auth, authorizeEmergency('super_admin'), exigeDonoEmergency, systemBackupCtrl.restaurarBackup);

try {
  const { ensureFreeradiusDict } = require('./src/utils/ensureFreeradiusDict');
  ensureFreeradiusDict();
} catch (err) {
  console.warn('[freeradius-dict] erro inesperado:', err.message);
}

// Handler global: erros nao tratados (corpo JSON invalido, multer, etc.) nunca vazam stack/mensagem interna.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err && (err.status || err.statusCode);
  if (status === 400 || (err && err.type === 'entity.parse.failed')) return res.status(400).json({ message: 'Requisição inválida' });
  if (status === 404) return res.status(404).json({ message: 'Não encontrado' });
  if (status === 413 || (err && err.type === 'entity.too.large')) return res.status(413).json({ message: 'Requisição grande demais' });
  console.error('[erro-nao-tratado]', req.method, req.path, err && err.message);
  res.status(500).json({ message: 'Erro interno' });
});

// LISTEN_HOST (ex.: 127.0.0.1) restringe a interface; sem ele escuta em todas, como sempre (Docker/Traefik).
const listenHost = process.env.LISTEN_HOST && String(process.env.LISTEN_HOST).trim()
const aoSubir = () => {
  console.log(`API rodando na porta ${process.env.PORT || 3001}${listenHost ? ' em ' + listenHost : ''}`)
}
if (listenHost) app.listen(process.env.PORT || 3001, listenHost, aoSubir)
else app.listen(process.env.PORT || 3001, aoSubir)
