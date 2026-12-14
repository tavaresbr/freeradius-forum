const express = require("express");
const multer = require("multer");
const c = require("../controllers/atendimentoController");
const x = require("../controllers/atendimentoExtrasController");
const au = require("../controllers/atendimentoAutomacaoController");
const rel = require("../controllers/atendimentoRelatoriosController");
const contatos = require("../controllers/atendimentoContatosController");
const np = require("../controllers/naoPerturbeController");
const mt = require("../controllers/manutencoesController");
const atec = require("../controllers/alertasTecnicosController");
const indic = require("../controllers/indicacoesController");
const grp = require("../controllers/atendimentoGruposController");
const checkPermissao = require("../middleware/checkPermissao");
const exigeRecurso = require("../middleware/recurso");
const { sugestaoIaLimiter, atendimentoEnvioLimiter, novaConversaLimiter } = require("../middleware/rateLimiters");

const router = express.Router();

// Guard do modulo `leads` para o mount do server.js. checkPermissao mapeia DELETE para `excluir`, que o
// Usuario Padrao nao tem; cancelar agendada, apagar etiqueta e apagar resposta rapida sao tarefas de quem
// edita, entao so essas 3 rotas passam a pedir `editar`. As demais continuam como antes.
// ATENCAO: so vale se o mount em server.js usar `atendimentoRoutes.permissaoLeads` no lugar de checkPermissao('leads').
const permLeads = checkPermissao("leads");
const DELETE_COMO_EDICAO = /^\/(agendadas|etiquetas|respostas-rapidas)\/[^/]+\/?$/;
router.permissaoLeads = (req, res, next) => {
  if (req.method === "DELETE" && DELETE_COMO_EDICAO.test(req.path)) {
    const comoPut = Object.create(req, { method: { value: "PUT" } });
    return permLeads(comoPut, res, next);
  }
  return permLeads(req, res, next);
};

// /api/atendimento so exige 'leads' (Usuario Padrao tem). Configuracao, envio em massa e dados sensiveis
// exigem tambem o modulo 'configuracoes' (so Administrador): GET=ver, POST=criar, PUT=editar.
const cfg = checkPermissao("configuracoes");

// Arquivo so em memoria (validado e gravado pelo servico); limite do WhatsApp para midia: 16 MB
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024, files: 1 } });
const comArquivo = (req, res, next) => upload.single("arquivo")(req, res, (err) => {
  if (!err) return next();
  res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "Arquivo muito grande (máximo 16 MB)" : "Arquivo inválido" });
});

router.get("/numeros", c.listarNumeros);
router.get("/conversas", c.listarConversas);
router.get("/conversas/:id/mensagens", c.listarMensagens);
router.post("/conversas/:id/mensagens", atendimentoEnvioLimiter, c.enviarMensagem);
router.post("/conversas/:id/midia", atendimentoEnvioLimiter, comArquivo, c.enviarMidia);
router.get("/midia/:id", c.servirMidia);
router.put("/conversas/:id", c.atualizarConversa);
router.post("/conversas/:id/lida", c.marcarLida);
router.get("/nao-lidas", c.naoLidas);

// Dia a dia: dono da conversa, localizacao e contato
router.get("/atendentes", x.listarAtendentes);
router.post("/conversas/:id/assumir", x.assumirConversa);
router.post("/conversas/:id/transferir", x.transferirConversa);
router.post("/conversas/:id/localizacao", atendimentoEnvioLimiter, x.enviarLocalizacao);
router.post("/conversas/:id/contato", atendimentoEnvioLimiter, x.enviarContato);
router.post("/webhook/garantir", c.garantirWebhook);

// Automacao: resposta automatica (horario) e mensagens agendadas / lembretes
router.get("/automacao", cfg, au.obterAutomacao);
router.put("/automacao", cfg, au.salvarAutomacao);
router.get("/conversas/:id/agendadas", au.listarAgendadas);
router.post("/conversas/:id/agendadas", au.criarAgendada);
router.delete("/agendadas/:id", au.cancelarAgendada);

// Receita: aviso "seu tempo esta acabando"
router.get("/relatorios", rel.relatorios);
router.get("/ia-status", rel.iaStatus);
router.post("/conversas/:id/sugerir", sugestaoIaLimiter, rel.sugerir);
router.post("/conversas/:id/ia", sugestaoIaLimiter, rel.acaoIa);
router.get("/chatbot", cfg, au.obterChatbot);
router.put("/chatbot", cfg, au.salvarChatbot);
router.get("/alerta-espera", cfg, au.obterAlertaEspera);
router.put("/alerta-espera", cfg, au.salvarAlertaEspera);
router.post("/alerta-espera/teste", cfg, sugestaoIaLimiter, au.testarAlertaEspera);
router.get("/ia-atendente", cfg, au.obterIaAtendente);
router.put("/ia-atendente", cfg, au.salvarIaAtendente);
router.post("/ia-atendente/testar", cfg, sugestaoIaLimiter, au.testarIaAtendente);
router.get("/pos-compra", cfg, au.obterPosCompra);
router.put("/pos-compra", cfg, au.salvarPosCompra);
router.get("/renovacao/relatorio", cfg, au.relatorioRenovacao);
router.get("/renovacao", cfg, au.obterRenovacao);
router.put("/renovacao", cfg, au.salvarRenovacao);
router.get("/aviso-expiracao", cfg, au.obterAviso);
router.put("/aviso-expiracao", cfg, au.salvarAviso);
router.post("/aviso-expiracao/teste", cfg, atendimentoEnvioLimiter, au.testarAviso);

// Fase 3: notas, etiquetas, respostas rapidas, painel do cliente, nova conversa
router.get("/contatos", contatos.listarContatos);
router.get("/grupos/origens", grp.origens);
router.get("/grupos", grp.listar);
router.get("/grupos/:jid/previa", grp.previa);
// exporta telefones de terceiros: como a exportacao da base de clientes (Administrador + recurso `exportacao`)
router.get("/grupos/:jid/membros/export", cfg, exigeRecurso("exportacao"), grp.exportar);
router.post("/grupos/:jid/importar", cfg, novaConversaLimiter, grp.importar);
router.post("/conversas", novaConversaLimiter, x.novaConversa);
router.post("/conversas/:id/notas", x.criarNota);
router.put("/conversas/:id/etiquetas", x.definirEtiquetasDaConversa);
router.get("/conversas/:id/cliente", x.clienteDaConversa);
router.post("/conversas/:id/vincular", x.vincularCliente);
router.post("/conversas/:id/criar-cliente", x.criarClienteDaConversa);
router.get("/clientes", x.buscarClientes);
router.get("/etiquetas", x.listarEtiquetas);
router.post("/etiquetas", x.criarEtiqueta);
router.put("/etiquetas/:id", x.atualizarEtiqueta);
router.delete("/etiquetas/:id", x.excluirEtiqueta);
router.get("/respostas-rapidas", x.listarRespostas);
router.post("/respostas-rapidas/padrao", cfg, x.criarModelosPadrao);
router.post("/respostas-rapidas", x.criarResposta);
router.put("/respostas-rapidas/:id", x.atualizarResposta);
router.delete("/respostas-rapidas/:id", x.excluirResposta);

// Nao perturbe: lista central + horario de silencio
router.get("/nao-perturbe/config", cfg, np.obterConfig);
router.put("/nao-perturbe/config", cfg, np.salvarConfig);
router.get("/nao-perturbe/export", cfg, np.exportar);
router.post("/nao-perturbe/importar", cfg, novaConversaLimiter, np.importar);
router.get("/nao-perturbe", cfg, np.listar);
router.post("/nao-perturbe", cfg, np.adicionar);
router.delete("/nao-perturbe/:id", cfg, np.remover);

// Manutencoes programadas (avisos aos clientes por equipamento)
router.get("/manutencoes", cfg, mt.listar);
router.post("/manutencoes/previa", cfg, mt.previa);
router.post("/manutencoes", cfg, mt.criar);
router.put("/manutencoes/:id", cfg, mt.atualizar);
router.post("/manutencoes/:id/cancelar", cfg, mt.cancelar);

// Alertas tecnicos (feed, config e aviso aos clientes)
router.get("/alertas-tecnicos/config", cfg, atec.obterConfig);
router.put("/alertas-tecnicos/config", cfg, atec.salvarConfig);
router.get("/alertas-tecnicos", cfg, atec.listar);
router.post("/alertas-tecnicos", cfg, atec.criarManual);
router.post("/alertas-tecnicos/:id/resolver", cfg, atec.resolver);
router.get("/alertas-tecnicos/:id/previa", cfg, atec.previa);
router.post("/alertas-tecnicos/:id/avisar-clientes", cfg, atendimentoEnvioLimiter, atec.avisarClientes);

// Indicacoes (cliente indica cliente)
router.get("/indicacoes/config", cfg, indic.obterConfig);
router.put("/indicacoes/config", cfg, indic.salvarConfig);
router.get("/indicacoes", cfg, indic.listar);
router.post("/indicacoes/convite", cfg, atendimentoEnvioLimiter, indic.convite);
router.post("/indicacoes/:id/revogar", cfg, indic.revogar);

module.exports = router;
