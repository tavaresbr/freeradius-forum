// Log de auditoria do painel: quem fez o que. Gravado DEPOIS da resposta (so se deu certo) e nunca derruba a requisicao.
// Nao guarda corpo de requisicao, senha, CPF nem token: so a acao, a entidade e (quando util) uma contagem.
const db = require("../../db");

// [metodo, regex do caminho (sem query), acao, entidade]
const REGRAS = [
  ["POST", /^\/api\/atendimento\/grupos\/([^/]+)\/importar$/, "grupo.importar", "grupo"],
  ["PUT", /^\/api\/wireguard\/clients\/([0-9A-Za-z-]+)$/, "vpn.renomear", "vpn"],
  ["PUT", /^\/api\/mikrotiks\/(\d+)\/wifi$/, "equipamento.wifi", "equipamento"],
  ["DELETE", /^\/api\/leads\/massa$/, "cliente.excluir_massa", "cliente"],
  ["PUT", /^\/api\/leads\/massa$/, "cliente.editar_massa", "cliente"],
  ["DELETE", /^\/api\/leads\/(\d+)$/, "cliente.excluir", "cliente"],
  ["GET", /^\/api\/leads\/export$/, "cliente.exportar", "cliente"],
  ["GET", /^\/api\/leads\/export-contatos$/, "cliente.exportar", "cliente"],
  ["GET", /^\/api\/lgpd\/export-contatos$/, "cliente.exportar", "cliente"],
  ["GET", /^\/api\/lgpd\/export$/, "cliente.exportar", "cliente"],
  ["GET", /^\/api\/radius-logs\/export$/, "log.exportar", "log"],
  ["GET", /^\/api\/compliance\/export$/, "log.exportar", "log"],
  ["GET", /^\/api\/vouchers\/export$/, "voucher.exportar", "voucher"],
  ["GET", /^\/api\/atendimento\/grupos\/([^/]+)\/membros\/export$/, "grupo.exportar", "grupo"],
  ["GET", /^\/api\/atendimento\/nao-perturbe\/export$/, "nao_perturbe.exportar", "nao_perturbe"],
  ["POST", /^\/api\/clientes-import\/whatsapp\/importar$/, "cliente.importar_whatsapp", "cliente"],
  ["POST", /^\/api\/planos$/, "plano.criar", "plano"],
  ["PUT", /^\/api\/planos\/(\d+)$/, "plano.editar", "plano"],
  ["DELETE", /^\/api\/planos\/(\d+)$/, "plano.excluir", "plano"],
  ["POST", /^\/api\/admins$/, "usuario.criar", "usuario"],
  ["PUT", /^\/api\/admins\/(\d+)$/, "usuario.editar", "usuario"],
  ["DELETE", /^\/api\/admins\/(\d+)$/, "usuario.excluir", "usuario"],
  ["POST", /^\/api\/mikrotiks$/, "equipamento.criar", "equipamento"],
  ["PUT", /^\/api\/mikrotiks\/(\d+)$/, "equipamento.editar", "equipamento"],
  ["DELETE", /^\/api\/mikrotiks\/(\d+)$/, "equipamento.excluir", "equipamento"],
  ["POST", /^\/api\/mikrotiks\/(\d+)\/transferir$/, "equipamento.transferir", "equipamento"],
  ["DELETE", /^\/api\/portais\/(\d+)$/, "portal.excluir", "portal"],
  ["POST", /^\/api\/empresa-config\/([a-z_]+)$/, "config.salvar", "config"],
  ["POST", /^\/api\/empresa-config\/(efi)\/(?:certificado|webhook\/ativar)$/, "config.salvar", "config"],
  ["PUT", /^\/api\/empresa-config\/([a-z_]+)$/, "config.salvar", "config"],
  ["POST", /^\/api\/config-mercadopago$/, "config.salvar", "mercadopago"],
  ["POST", /^\/api\/efi$/, "config.salvar", "efi"],
  ["POST", /^\/api\/whatsapp\/config$/, "config.salvar", "whatsapp"],
  ["PUT", /^\/api\/atendimento\/automacao$/, "config.salvar", "automacao"],
  ["PUT", /^\/api\/atendimento\/aviso-expiracao$/, "config.salvar", "aviso_expiracao"],
  ["PUT", /^\/api\/alertas-equipamentos$/, "config.salvar", "alerta_equipamentos"],
  ["PUT", /^\/api\/atendimento\/chatbot$/, "config.salvar", "chatbot"],
  ["PUT", /^\/api\/atendimento\/alerta-espera$/, "config.salvar", "alerta_espera"],
  ["PUT", /^\/api\/atendimento\/ia-atendente$/, "config.salvar", "ia_atendente"],
  ["PUT", /^\/api\/whatsapp\/numeros\/padrao$/, "config.salvar", "numero_envios"],
  ["PUT", /^\/api\/whatsapp\/confirmacao-conexao$/, "config.salvar", "confirmacao_conexao"],
  ["PUT", /^\/api\/atendimento\/pos-compra$/, "config.salvar", "pos_compra"],
  ["PUT", /^\/api\/atendimento\/renovacao$/, "config.salvar", "renovacao"],
  ["PUT", /^\/api\/atendimento\/nao-perturbe\/config$/, "config.salvar", "nao_perturbe"],
  ["POST", /^\/api\/atendimento\/nao-perturbe$/, "nao_perturbe.adicionar", "nao_perturbe"],
  ["POST", /^\/api\/atendimento\/nao-perturbe\/importar$/, "nao_perturbe.importar", "nao_perturbe"],
  ["DELETE", /^\/api\/atendimento\/nao-perturbe\/(\d+)$/, "nao_perturbe.remover", "nao_perturbe"],
  ["POST", /^\/api\/atendimento\/manutencoes$/, "manutencao.criar", "manutencao"],
  ["PUT", /^\/api\/atendimento\/manutencoes\/(\d+)$/, "manutencao.editar", "manutencao"],
  ["POST", /^\/api\/atendimento\/manutencoes\/(\d+)\/cancelar$/, "manutencao.cancelar", "manutencao"],
  ["PUT", /^\/api\/atendimento\/alertas-tecnicos\/config$/, "config.salvar", "alertas_tecnicos"],
  ["POST", /^\/api\/atendimento\/alertas-tecnicos$/, "alerta_tecnico.criar", "alerta_tecnico"],
  ["POST", /^\/api\/atendimento\/alertas-tecnicos\/(\d+)\/avisar-clientes$/, "alerta_tecnico.avisar_clientes", "alerta_tecnico"],
  ["PUT", /^\/api\/atendimento\/indicacoes\/config$/, "config.salvar", "indicacoes"],
  ["POST", /^\/api\/atendimento\/indicacoes\/convite$/, "indicacao.convite", "indicacao"],
  ["POST", /^\/api\/atendimento\/indicacoes\/(\d+)\/revogar$/, "indicacao.revogar", "indicacao"],
  ["POST", /^\/api\/limpeza\/([a-z_-]+)$/, "limpeza.executar", "limpeza"],
  ["DELETE", /^\/api\/limpeza\/([a-z_-]+)$/, "limpeza.executar", "limpeza"],
  ["POST", /^\/api\/cupons$/, "cupom.criar", "cupom"],
  ["PUT", /^\/api\/cupons\/\d+$/, "cupom.editar", "cupom"],
  ["DELETE", /^\/api\/cupons\/\d+$/, "cupom.excluir", "cupom"],
  ["POST", /^\/api\/vouchers\/massa(-filtro)?$/, "voucher.massa", "voucher"],
  ["POST", /^\/api\/vouchers$/, "voucher.gerar", "voucher"],
  ["POST", /^\/api\/vouchers\/(\d+)\/cancelar$/, "voucher.cancelar", "voucher"],
  ["DELETE", /^\/api\/vouchers\/(\d+)$/, "voucher.excluir", "voucher"],
  ["POST", /^\/api\/pagamentos\/liberar\/(\d+)$/, "pagamento.liberar", "pagamento"],
  // RADIUS: o username costuma ser CPF/telefone/MAC, entao NAO entra como id (sem grupo de captura)
  ["POST", /^\/api\/radius\/criar-usuario$/, "radius.criar_usuario", "radius"],
  ["POST", /^\/api\/radius\/vincular-plano$/, "radius.vincular_plano", "radius"],
  ["DELETE", /^\/api\/radius\/usuarios\/[^/]+$/, "radius.excluir_usuario", "radius"],
  ["POST", /^\/api\/wireguard\/clients$/, "vpn.criar", "vpn"],
  ["DELETE", /^\/api\/wireguard\/clients\/([0-9A-Za-z-]+)$/, "vpn.excluir", "vpn"],
  ["DELETE", /^\/api\/campanhas\/(\d+)$/, "campanha.excluir", "campanha"],
  ["PUT", /^\/api\/portais\/(\d+)$/, "portal.editar", "portal"],
  ["PUT", /^\/api\/leads\/(\d+)$/, "cliente.editar", "cliente"],
  ["POST", /^\/api\/mikrotiks\/aplicar-padroes$/, "equipamento.aplicar_padroes", "equipamento"],
  ["POST", /^\/api\/mikrotiks\/(\d+)\/enviar-hotspot$/, "equipamento.enviar_hotspot", "equipamento"],
  ["POST", /^\/api\/promocoes-whatsapp\/(\d+)\/iniciar$/, "promocao.iniciar", "promocao"],
  ["POST", /^\/api\/avisos-operacionais\/(\d+)\/iniciar$/, "aviso_operacional.iniciar", "aviso_operacional"],
  ["POST", /^\/api\/update-publish\/create$/, "atualizacao.publicar", "atualizacao"],
  ["DELETE", /^\/api\/update-publish\/(\d{4}-\d{2}-\d{2}-\d{3})$/, "atualizacao.excluir", "atualizacao"],
  ["POST", /^\/api\/update-publish\/autorizados$/, "atualizacao.autorizado", "atualizacao_autorizado"],
  ["PUT", /^\/api\/update-publish\/autorizados\/(\d+)$/, "atualizacao.autorizado", "atualizacao_autorizado"],
  ["POST", /^\/api\/update-publish\/autorizados\/(\d+)\/nova-chave$/, "atualizacao.autorizado", "atualizacao_autorizado"],
  ["DELETE", /^\/api\/update-publish\/autorizados\/(\d+)$/, "atualizacao.autorizado", "atualizacao_autorizado"],
];

/** { acao, entidade, id } da requisicao, ou null se nao e' auditada. Puro (testavel). */
function classificar(metodo, caminho) {
  for (const [m, re, acao, entidade] of REGRAS) {
    if (m !== metodo) continue;
    const r = re.exec(caminho);
    if (r) return { acao, entidade, id: r[1] && !/^-/.test(r[1]) ? String(r[1]).slice(0, 60) : null };
  }
  return null;
}

async function registrar(req, acao, entidade, entidadeId, detalhes) {
  try {
    if (!req.empresa_id) return;
    await db.query(
      "INSERT INTO audit_logs (empresa_id, admin_id, acao, entidade, entidade_id, detalhes, ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [req.empresa_id, req.user?.id || null, String(acao).slice(0, 60), entidade ? String(entidade).slice(0, 60) : null,
        entidadeId ? String(entidadeId).slice(0, 60) : null, detalhes ? String(detalhes).slice(0, 500) : null,
        String(req.ip || "").replace(/^::ffff:/, "").slice(0, 45) || null]
    );
  } catch (err) {
    if (err.code !== "ER_NO_SUCH_TABLE") console.warn("[auditoria] nao gravou:", err.message);
  }
}

/** Middleware global de /api: ao terminar uma requisicao autenticada e bem-sucedida que casa uma regra, registra. */
function auditoriaMiddleware(req, res, next) {
  const caminho = String(req.originalUrl || "").split("?")[0].replace(/\/+$/, "");
  const regra = classificar(req.method, caminho);
  if (regra) {
    res.on("finish", () => {
      if (res.statusCode < 200 || res.statusCode >= 400 || !req.user) return;
      let detalhes = null;
      const n = Array.isArray(req.body?.ids) ? req.body.ids.length : null;
      if (n) detalhes = `${n} registro(s)`;
      registrar(req, regra.acao, regra.entidade, regra.id, detalhes);
    });
  }
  next();
}

module.exports = { REGRAS, classificar, registrar, auditoriaMiddleware };
