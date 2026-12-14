// Rate limiters compartilhados (express-rate-limit v8).
// Protegem endpoints publicos sensiveis contra brute-force / abuso.
// Atras do nginx: server.js define app.set('trust proxy', 1) pra keying por IP real.
const crypto = require('crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { normalizarMac } = require('../utils/entradaSegura');

const jsonHandler = (mensagem) => (req, res /*, next, options */) => {
  res.status(429).json({ error: mensagem });
};

// Logins admin/portal: agressivo (brute-force de credenciais).
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,      // 15 min
  limit: 30,                     // 30 FALHAS de login por IP por janela
  skipSuccessfulRequests: true,  // login OK (2xx) nao consome cota: quem acerta a senha nunca trava
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas tentativas de login. Tente novamente em alguns minutos.'),
});

// Falhas de login por E-MAIL + IP (alem do teto por IP): freia a adivinhacao de senha de uma conta
// especifica sem permitir que um terceiro tranque o dono (a chave inclui o IP de quem erra).
const loginPorContaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    return `${ipKeyGenerator(req.ip)}|${crypto.createHash('sha256').update(email).digest('hex').slice(0, 24)}`;
  },
  handler: jsonHandler('Muitas tentativas de login para esta conta. Tente novamente em alguns minutos.'),
});

// Limites de FALHAS (4xx; a requisicao aprovada nao consome cota) do captive portal. Todos os clientes de um
// estabelecimento saem pelo MESMO IP publico, entao um teto so por IP tranca o local inteiro por causa de um
// unico aparelho com erro. Duas travas: (1) IP+MAC valido (aparelho; `extra` acrescenta o CPF no cartao) com o
// limite normal e (2) teto por IP 10x maior, que so segura abuso grosseiro. Sem MAC valido no corpo o IP volta a
// valer o limite normal (nao ha identidade de aparelho). O MAC vem do cliente (spoofavel): girar MAC contorna so
// a trava (1), nunca o teto (2).
const hashCurto = (v) => crypto.createHash('sha256').update(String(v || '').toLowerCase()).digest('hex').slice(0, 24);
function macValidoDoCorpo(req) {
  return normalizarMac((req.body && req.body.mac) || '').toLowerCase().replace(/[^0-9a-f]/g, '');
}
// MACs DISTINTOS com falha por IP na janela (memoria do processo, podada por tempo e tamanho). O teto ampliado
// por IP so vale enquanto o IP tem poucos MACs diferentes errando (NAT legitimo); quem manda um MAC aleatorio a
// cada tentativa passa de MAX_MACS_NAT e volta ao limite base. O corpo e' do cliente, entao o multiplicador nao
// pode depender do MAC valido ser apenas "presente".
const MAX_MACS_NAT = 3;
const MAX_IPS_RASTREADOS = 20000;
const macsPorIp = new Map(); // chave do IP -> { ate, macs:Set }
function podarMacs(agora) {
  for (const [k, v] of macsPorIp) if (v.ate <= agora) macsPorIp.delete(k);
  while (macsPorIp.size > MAX_IPS_RASTREADOS) macsPorIp.delete(macsPorIp.keys().next().value);
}
function registrarMacComFalha(chave, mac, windowMs) {
  const agora = Date.now();
  let e = macsPorIp.get(chave);
  if (!e || e.ate <= agora) { e = { ate: agora + windowMs, macs: new Set() }; macsPorIp.set(chave, e); }
  if (e.macs.size < 50) e.macs.add(mac);
  if (macsPorIp.size > MAX_IPS_RASTREADOS) podarMacs(agora);
}
function macsDistintosDoIp(chave) {
  const e = macsPorIp.get(chave);
  return e && e.ate > Date.now() ? e.macs.size : 0;
}
function falhasPorIpEAparelho({ windowMs, limit, handler, extra }) {
  const base = { windowMs, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true, handler };
  const chaveIp = (req) => `ip:${ipKeyGenerator(req.ip)}`;
  // Conta o MAC de toda resposta de falha (>= 400) para decidir o teto das proximas requisicoes.
  const rastrear = (req, res, next) => {
    const mac = macValidoDoCorpo(req);
    if (mac) res.on('finish', () => { if (res.statusCode >= 400) registrarMacComFalha(chaveIp(req), mac, windowMs); });
    next();
  };
  const porIp = rateLimit({
    ...base,
    limit: (req) => (!macValidoDoCorpo(req) ? limit : macsDistintosDoIp(chaveIp(req)) <= MAX_MACS_NAT ? limit * 10 : limit * 5),
    keyGenerator: chaveIp,
  });
  const porAparelho = rateLimit({
    ...base,
    limit,
    skip: (req) => !macValidoDoCorpo(req),
    keyGenerator: (req) => `dev:${ipKeyGenerator(req.ip)}|${macValidoDoCorpo(req)}${extra ? `|${hashCurto(extra(req))}` : ''}`,
  });
  return [rastrear, porIp, porAparelho];
}

// Cartao no hotspot (POST /api/pagamentos/gerar-cartao): endpoint publico que cobra na conta MP da empresa.
// Sem teto proprio serve para "testar cartoes" em massa.
const cartaoHotspotLimiters = [
  ...falhasPorIpEAparelho({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    extra: (req) => req.body?.cpf || req.body?.identification_number,
    handler: jsonHandler('Muitas tentativas de pagamento com cartao. Aguarde alguns minutos ou pague com PIX.'),
  }),
];

// Resgate de voucher (POST /api/voucher-portal/resgatar): contra forca bruta de codigos. A chave do aparelho
// inclui o IP: so o MAC deixaria qualquer um travar a vitima girando o MAC dela.
const voucherFalhasLimiters = falhasPorIpEAparelho({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  handler: jsonHandler('Muitas tentativas de voucher. Aguarde alguns minutos.'),
});

// Cupom de desconto (validar / gerar PIX): contra forca bruta de codigos.
const cupomFalhasLimiter = encadearFalhas(falhasPorIpEAparelho({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  handler: jsonHandler('Muitas tentativas. Aguarde alguns minutos.'),
}));
function encadearFalhas(lista) {
  return (req, res, next) => {
    let i = 0;
    const passo = (err) => (err || i >= lista.length ? next(err) : lista[i++](req, res, passo));
    passo();
  };
}

// Registro de empresa: evita criacao em massa.
const registroLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas solicitacoes de registro. Tente novamente mais tarde.'),
});

// Consulta de CNPJ (GET /api/cnpj/:cnpj): publica, chama API externa; teto por IP.
const cnpjLookupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas consultas de CNPJ. Tente novamente mais tarde.'),
});

// Consulta de CEP (GET /api/cep/:cep): publica, chama API externa; teto por IP.
const cepLookupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas consultas de CEP. Tente novamente mais tarde.'),
});

// Pedido de contratacao do site (POST /api/site/pedido): evita spam de leads.
const sitePedidoLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitos pedidos enviados. Tente novamente mais tarde.'),
});

// Promocoes por WhatsApp (criar/iniciar/teste): poucas por hora e por IP; o ritmo real de envio e' do job.
const promocaoLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas operações de promoção. Tente novamente mais tarde.'),
});

// Dominio proprio (salvar/verificar/ativar): certbot e lento e tem limite de tentativas no Let's Encrypt.
const dominioLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas operações de domínio. Tente novamente mais tarde.'),
});

// Cartao da assinatura SaaS: limita tentativas (card testing) por IP.
const cartaoAssinaturaLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas tentativas de pagamento com cartão. Tente novamente mais tarde.'),
});

// Endpoints publicos do captive portal (pagamentos, acesso temporario, etc).
// Limite mais folgado por causa de polling de status, mas ainda limita abuso/enumeracao.
// Webhook da Evolution (mesmo IP para todas as empresas: teto alto; o token da URL e' quem autentica).
const whatsappWebhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas requisicoes.'),
});

// Sugestao de resposta por IA: custo real por chamada, limite por usuario logado.
const sugestaoIaLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `adm:${req.user?.id || ipKeyGenerator(req.ip)}`,
  handler: jsonHandler('Muitas sugestões em pouco tempo. Tente novamente mais tarde.'),
});

// Envio de mensagens no atendimento: por usuario logado (evita disparo em massa pela tela).
const atendimentoEnvioLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `adm:${req.user?.id || ipKeyGenerator(req.ip)}`,
  handler: jsonHandler('Muitas mensagens em pouco tempo. Aguarde um instante.'),
});

// Iniciar conversa com quem nao escreveu primeiro: poucas por hora e por usuario (risco de bloqueio do numero).
const novaConversaLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `nova:${req.user?.id || ipKeyGenerator(req.ip)}`,
  handler: jsonHandler('Muitas conversas novas em pouco tempo. Aguarde antes de iniciar outras.'),
});

// Todos os clientes de um local saem pelo MESMO IP publico: um teto so por IP derrubava o hotspot inteiro.
// Cada limite abaixo tem DUAS travas: (1) IP+MAC (aparelho) com o limite "normal" e (2) um teto por IP bem
// mais alto (10x), que so segura abuso grosseiro. Sem MAC valido no corpo/query so vale o teto por IP.
// O MAC vem do cliente (spoofavel): girar MAC contorna so a trava (1), nunca o teto (2).
const macDaRequisicao = (req) => normalizarMac((req.body && req.body.mac) || (req.query && req.query.mac) || '').toLowerCase().replace(/[^0-9a-f]/g, '');
const encadear = (a, b) => (req, res, next) => a(req, res, (err) => (err ? next(err) : b(req, res, next)));
function limitePorIpEDispositivo({ windowMs, limitDispositivo, fatorTetoIp = 10, handler }) {
  const base = { windowMs, standardHeaders: true, legacyHeaders: false, handler };
  const tetoIp = rateLimit({ ...base, limit: limitDispositivo * fatorTetoIp, keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip)}` });
  const porDispositivo = rateLimit({
    ...base,
    limit: limitDispositivo,
    skip: (req) => !macDaRequisicao(req),
    keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${macDaRequisicao(req)}`,
  });
  return encadear(tetoIp, porDispositivo);
}

const publicApiLimiter = limitePorIpEDispositivo({
  windowMs: 60 * 1000, // 1 min
  limitDispositivo: 120,
  handler: jsonHandler('Muitas requisicoes. Aguarde alguns instantes.'),
});

// Cadastro/login do captive portal (LGPD, lead, cliente): muitos aparelhos dividem o IP do
// estabelecimento (teto por IP 10x maior; o limite normal vale por IP+MAC); as travas por
// CPF/dispositivo ficam nos controllers.
const cadastroPortalLimiter = limitePorIpEDispositivo({
  windowMs: 60 * 1000,
  limitDispositivo: 90,
  handler: jsonHandler('Muitas requisicoes. Aguarde alguns instantes.'),
});

// Leitura publica de configuracao de portal/planos/campanha (GET, sem efeito colateral).
const leituraPortalLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas requisicoes. Aguarde alguns instantes.'),
});

// Metricas do pre-portal (view/clique de campanha): publico e disparado pelo navegador de cada cliente,
// que no hotspot divide o IP do estabelecimento — limite folgado, so contem abuso grosseiro.
const campanhaMetricaLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas requisicoes. Aguarde alguns instantes.'),
});

// Check de atualizacao dos alunos (valida email Hotmart) - anti-enumeracao.
const updateCheckLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 min
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Muitas verificacoes de atualizacao. Aguarde.'),
});

// Busca de cadastro por CPF (POST /api/lgpd/consulta-cpf): protege dados de terceiros.
// Tres travas empilhadas (cada busca bem-sucedida usa 2 chamadas: buscar + confirmar):
//  - por dispositivo (IP + MAC do corpo): 10 chamadas/hora;
//  - por CPF consultado: 10 chamadas/hora, para barrar tentativa de adivinhar a data de nascimento;
//  - por IP: 1500 buscas que NAO acharam por hora, teto de seguranca (hotspots dividem o IP publico, por
//    isso bem folgado e sem contar quem acerta).
// Memoria do processo: zera se o PM2 reiniciar.
const macDoCorpo = (req) => String((req.body && req.body.mac) || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 12);
const cpfDoCorpo = (req) => String((req.body && req.body.cpf) || '').replace(/\D/g, '').slice(0, 11);
const msgCpf = 'Muitas tentativas de busca. Tente novamente mais tarde.';
// So as buscas que NAO acharam (palpites de data) consomem as travas por dispositivo e por CPF: quem
// acerta a data ja tem o segundo fator, e assim o titular nao se tranca sozinho ao consultar/confirmar
// (cada busca bem-sucedida usa 2 chamadas). O controller marca res.locals.consultaEncontrada.
const buscaAchou = (req, res) => res.locals.consultaEncontrada === true;

const cpfLookupPorDispositivo = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${macDoCorpo(req)}`,
  skipSuccessfulRequests: true,
  requestWasSuccessful: buscaAchou,
  handler: jsonHandler(msgCpf),
});

const cpfLookupPorCpf = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  // Guarda so um hash do CPF na memoria do limitador
  keyGenerator: (req) => {
    const cpf = cpfDoCorpo(req);
    return cpf ? 'cpf:' + crypto.createHash('sha256').update(cpf).digest('hex') : ipKeyGenerator(req.ip);
  },
  skipSuccessfulRequests: true,
  requestWasSuccessful: buscaAchou,
  handler: jsonHandler(msgCpf),
});

const cpfLookupPorIp = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: buscaAchou,
  handler: jsonHandler(msgCpf),
});

const cpfLookupLimiters = [cpfLookupPorIp, cpfLookupPorDispositivo, cpfLookupPorCpf];

module.exports = { __macsPorIp: macsPorIp, falhasPorIpEAparelho, sugestaoIaLimiter, novaConversaLimiter, whatsappWebhookLimiter, atendimentoEnvioLimiter, cartaoHotspotLimiters, voucherFalhasLimiters, cupomFalhasLimiter, loginLimiter, loginPorContaLimiter, registroLimiter, cnpjLookupLimiter, cepLookupLimiter, sitePedidoLimiter, cartaoAssinaturaLimiter, publicApiLimiter, cadastroPortalLimiter, leituraPortalLimiter, campanhaMetricaLimiter, promocaoLimiter, dominioLimiter, updateCheckLimiter, cpfLookupLimiters };
