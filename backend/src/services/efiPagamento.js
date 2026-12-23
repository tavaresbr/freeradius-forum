const db = require("../../db");
const efi = require("../utils/efiClient");
const { liberarUsuario } = require("../controllers/mikrotikAPIController");
const { registrarUsoCupom } = require("../utils/cupons");
const { normalizarCpfPagador, PAGADOR_DESCONHECIDO } = require("../utils/pagadorCpf");
const { removerAcessoSeSemOutroPagamento } = require("../utils/revogarAcessoPagamento");

/**
 * Cartao (API Cobrancas): relê a cobranca na Efí e diz se ela e' exatamente a deste registro e esta paga.
 * Devolve 'pago' | 'recusado' | 'pendente' | 'ignorado'.
 */
async function situacaoCartao(cfg, pag) {
  const cob = await efi.obterCobrancaCartao(cfg, pag.mp_pagamento_id);
  if (!cob) return "pendente";
  if (String(cob.charge_id) !== String(pag.mp_pagamento_id) || cob.custom_id !== efi.referenciaDe(pag.id, pag.empresa_id)) {
    console.warn(`[efi] referencia do cartao nao confere (pag=${pag.id}): nao aprova`);
    return "ignorado";
  }
  if (efi.STATUS_CARTAO_RECUSADO.includes(cob.status)) return "recusado";
  if (!efi.STATUS_CARTAO_PAGO.includes(cob.status)) return "pendente";
  if (Number(cob.total) !== Number(pag.valor)) { // os dois em centavos
    console.warn(`[efi] valor do cartao (${cob.total}) diferente do esperado (${pag.valor}) (pag=${pag.id}): nao aprova`);
    return "ignorado";
  }
  return "pago";
}

/**
 * Confere na Efí (nunca pelo corpo do webhook) se a cobranca do pagamento interno foi paga e, se sim,
 * aprova e libera o acesso. Idempotente: webhook repetido e polling convivem (marcador `liberado_em`).
 * Devolve { resultado: 'approved' | 'pending' | 'ignorado', cred }.
 */
async function confirmarComCredencial(pagamentoId) {
  let cred = null;
  const [[pag]] = await db.query(
    `SELECT id, empresa_id, plano_id, status, valor, mp_pagamento_id, gateway, metodo_pagamento,
            mac, IP AS ip, nome_plano, cpf, cliente_id, portal_id, telefone
       FROM pagamentos WHERE id = ?`,
    [pagamentoId]
  );
  if (!pag || pag.gateway !== "efi" || !pag.mp_pagamento_id) return { resultado: "ignorado", cred };

  const cfg = await efi.carregarConfig(pag.empresa_id);
  const cartao = pag.metodo_pagamento === "cartao";
  if (cartao ? !efi.cartaoCompleto(cfg) : !efi.completa(cfg)) return { resultado: "ignorado", cred };

  if (cartao && pag.status !== "approved" && pag.status !== "expirado") {
    if (pag.status === "rejected") return { resultado: "ignorado", cred };
    const situacao = await situacaoCartao(cfg, pag);
    if (situacao === "recusado") {
      await db.query(
        "UPDATE pagamentos SET status = 'rejected' WHERE id = ? AND status NOT IN ('approved', 'expirado')",
        [pag.id]
      );
      return { resultado: "rejected", cred };
    }
    if (situacao !== "pago") return { resultado: situacao === "pendente" ? "pending" : "ignorado", cred };
    let duracao = 60;
    if (pag.plano_id) {
      const [[plano]] = await db.query(
        "SELECT duracao_minutos FROM planos WHERE id = ? AND empresa_id = ?",
        [pag.plano_id, pag.empresa_id]
      );
      if (plano?.duracao_minutos) duracao = plano.duracao_minutos;
    }
    await db.query(
      `UPDATE pagamentos SET status = 'approved', expira_em = DATE_ADD(NOW(), INTERVAL ? MINUTE)
        WHERE id = ? AND status NOT IN ('approved', 'expirado')`,
      [duracao, pag.id]
    );
  } else if (pag.status !== "approved" && pag.status !== "expirado") {
    const cob = await efi.obterCobranca(cfg, pag.mp_pagamento_id);
    if (cob?.status !== "CONCLUIDA") return { resultado: "pending", cred };

    // A cobranca precisa ser exatamente a deste registro (txid, referencia e valor), senao um pagamento
    // real e barato aprovaria um caro ainda em aberto.
    const ref = (Array.isArray(cob.infoAdicionais) ? cob.infoAdicionais : []).find((i) => i?.nome === "ref")?.valor;
    if (cob.txid !== pag.mp_pagamento_id || ref !== efi.referenciaDe(pag.id, pag.empresa_id)) {
      console.warn(`[efi] referencia nao confere (pag=${pag.id}): nao aprova`);
      return { resultado: "ignorado", cred };
    }
    const esperado = Number(pag.valor) / 100; // pagamentos.valor guarda CENTAVOS; a Efí usa reais
    const recebimentos = Array.isArray(cob.pix) ? cob.pix : [];
    const pago = recebimentos.reduce((s, p) => s + (Number(p?.valor) || 0), 0);
    if (Math.abs(esperado - Number(cob.valor?.original)) > 0.01 || pago + 0.01 < esperado) {
      console.warn(`[efi] valor pago (${pago}) diferente do esperado (${esperado}) (pag=${pag.id}): nao aprova`);
      return { resultado: "ignorado", cred };
    }
    // Pix ja devolvido ao pagador nao libera acesso.
    if (recebimentos.some((p) => Array.isArray(p?.devolucoes) && p.devolucoes.length)) {
      console.warn(`[efi] cobranca com devolucao (pag=${pag.id}): nao aprova`);
      return { resultado: "ignorado", cred };
    }

    let duracao = 60;
    if (pag.plano_id) {
      const [[plano]] = await db.query(
        "SELECT duracao_minutos FROM planos WHERE id = ? AND empresa_id = ?",
        [pag.plano_id, pag.empresa_id]
      );
      if (plano?.duracao_minutos) duracao = plano.duracao_minutos;
    }
    // CPF de quem pagou, quando a Efí informa (gnExtras.pagador); senao o pagamento NAO confirma o CPF do cadastro.
    const pagador = normalizarCpfPagador(recebimentos[0]?.gnExtras?.pagador?.cpf) || PAGADOR_DESCONHECIDO;
    await db.query(
      `UPDATE pagamentos SET status = 'approved', expira_em = DATE_ADD(NOW(), INTERVAL ? MINUTE),
              pagador_cpf = COALESCE(pagador_cpf, ?)
        WHERE id = ? AND status NOT IN ('approved', 'expirado')`,
      [duracao, pagador, pag.id]
    );
  }

  // Idempotencia atomica da liberacao (mesmo marcador do webhook MP, Asaas, polling e cartao).
  if (pag.mac && pag.nome_plano) {
    const [m] = await db.query(
      "UPDATE pagamentos SET liberado_em = NOW() WHERE id = ? AND status = 'approved' AND liberado_em IS NULL",
      [pag.id]
    );
    if (m.affectedRows > 0) {
      await registrarUsoCupom(pag.id);
      try {
        cred = await liberarUsuario({
          mac: pag.mac,
          ip: pag.ip,
          plano: pag.nome_plano,
          plano_id: pag.plano_id || null,
          empresa_id: pag.empresa_id,
          cpf: pag.cpf || null,
          cliente_id: pag.cliente_id || null,
          portal_id: pag.portal_id || null,
          telefone: pag.telefone || null,
          contexto_tipo: cartao ? "pagamento_cartao" : "pagamento_pix",
          empilharTempo: true,
          referencia_id: pag.id,
        });
      } catch (err) {
        console.error("[efi] erro ao liberar usuario:", err.message);
        await db.query("UPDATE pagamentos SET liberado_em = NULL, observacao = ? WHERE id = ?", [
          `Erro ao liberar: ${err.message}`.slice(0, 250), pag.id,
        ]);
      }
    }
  }
  return { resultado: "approved", cred };
}

/** Devolve 'approved' | 'pending' | 'rejected' | 'ignorado'. */
async function confirmarPagamentoEfi(pagamentoId) {
  return (await confirmarComCredencial(pagamentoId)).resultado;
}

/**
 * Estorno/contestacao de CARTAO ja aprovado: relê a cobranca na Efí e, se foi devolvida ou contestada,
 * marca o pagamento e revoga o acesso (mesma regra do Mercado Pago e do Asaas). Idempotente.
 * Devolve 'revogado' | 'mantido' | 'ignorado'.
 */
async function estornarCartaoEfi(pagamentoId) {
  const [[pag]] = await db.query(
    "SELECT id, empresa_id, status, mp_pagamento_id, gateway, metodo_pagamento, mac, cpf FROM pagamentos WHERE id = ?",
    [pagamentoId]
  );
  if (!pag || pag.gateway !== "efi" || pag.metodo_pagamento !== "cartao" || !pag.mp_pagamento_id || pag.status !== "approved") return "ignorado";
  const cfg = await efi.carregarConfig(pag.empresa_id);
  if (!efi.cartaoCompleto(cfg)) return "ignorado";
  const cob = await efi.obterCobrancaCartao(cfg, pag.mp_pagamento_id);
  const novo = efi.ESTORNO_CARTAO[cob?.status];
  if (!novo) return "ignorado";
  if (String(cob.charge_id) !== String(pag.mp_pagamento_id) || cob.custom_id !== efi.referenciaDe(pag.id, pag.empresa_id)) {
    console.warn(`[efi] referencia nao confere no estorno (pag=${pag.id}): ignora`);
    return "ignorado";
  }
  const [m] = await db.query(
    "UPDATE pagamentos SET status = ? WHERE id = ? AND empresa_id = ? AND status = 'approved'",
    [novo, pag.id, pag.empresa_id]
  );
  if (!m || m.affectedRows < 1) return "ignorado";
  const removido = await removerAcessoSeSemOutroPagamento(pag);
  return removido ? "revogado" : "mantido";
}

module.exports = { confirmarPagamentoEfi, confirmarComCredencial, estornarCartaoEfi };
