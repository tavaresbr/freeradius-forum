"use strict";
// Limitadores por USUARIO (admin logado) das rotas de escrita do painel que tem efeito caro/externo:
// cadastro de equipamento (reinicia o FreeRADIUS) e criacao de peer VPN (cria cliente no wg-easy).
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

const chaveUsuario = (req) => `adm:${(req.user && req.user.id) || ipKeyGenerator(req.ip)}`;

const handler = (mensagem) => (req, res) => res.status(429).json({ message: mensagem, error: mensagem });

/** POST/PUT/DELETE de equipamento: 30 por 10 min por admin. */
const escritaEquipamentoLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: chaveUsuario,
  handler: handler("Muitas alterações de equipamentos em pouco tempo. Aguarde alguns minutos e tente de novo."),
});

/** Criar peer VPN: 20 por hora por admin. */
const criarPeerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: chaveUsuario,
  handler: handler("Muitos peers criados em pouco tempo. Aguarde um pouco e tente de novo."),
});

const METODOS_ESCRITA = new Set(["POST", "PUT", "DELETE"]);
/** Aplica o limitador so ao cadastro/edicao/remocao do equipamento em si (raiz e /:id), nao as acoes `/:id/algo`. */
function limitarEscritaEquipamento(req, res, next) {
  const raizOuId = req.path === "/" || /^\/\d+\/?$/.test(req.path);
  if (!METODOS_ESCRITA.has(req.method) || !raizOuId) return next();
  return escritaEquipamentoLimiter(req, res, next);
}

module.exports = { escritaEquipamentoLimiter, criarPeerLimiter, limitarEscritaEquipamento };
