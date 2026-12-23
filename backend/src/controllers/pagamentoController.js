const schemaCache = require("../utils/schemaCache");
const db = require("../../db");
const { resolverUsername } = require("../utils/usernameRadius");
const { getConfig } = require("../models/ConfigMercadoPago");
const axios = require("axios");
const { ipKeyGenerator } = require("express-rate-limit");
const { v4: uuidv4 } = require("uuid");
const crypto = require("crypto");
const { validarAssinaturaWebhook } = require("../utils/mpSignature");
const liberarModulo = require("./mikrotikAPIController");
const { liberarUsuario } = liberarModulo;
const { gerarAcessoTemporario } = require("./authTempController");
const { obterSenhaRadius } = require("../utils/radiusPassword");
const { bloqueiaPagamentoAlheio, MSG_PAGAMENTO_ALHEIO, planoEhInterno, macJaConectado, verificarSaldoRadius } = require("../utils/leadUtils");
const { extrairCpfPagador, cpfCompativel, PAGADOR_DESCONHECIDO } = require("../utils/pagadorCpf");
const { baseUrlPublica } = require("../utils/baseUrl");
const { validarCPF } = require("../utils/cpf");
const { normalizarMac, normalizarIp, normalizarId } = require("../utils/entradaSegura");
const { montarGatewayInfo } = require("../gateways/gatewayLiberacao");
const { tratarSessaoAtiva } = require("../utils/sessaoAtiva");
const { resolverCupom, registrarUsoCupom, MSG_INVALIDO: MSG_CUPOM_INVALIDO } = require("../utils/cupons");
const asaas = require("../utils/asaasClient");
const efi = require("../utils/efiClient");
const { confirmarPagamentoEfi, confirmarComCredencial: confirmarEfiComCredencial } = require("../services/efiPagamento");
const { confirmarPagamentoAsaas, confirmarComCredencial } = require("../services/asaasPagamento");
const { vincularPagamento: vincularIndicacao } = require("../services/indicacoes");
const { removerAcessoSeSemOutroPagamento } = require("../utils/revogarAcessoPagamento");

// Resolve empresa_id a partir do plano (para endpoints públicos)
async function resolveEmpresaId(planoId) {
  const [[plano]] = await db.query("SELECT empresa_id FROM planos WHERE id = ?", [planoId]);
  return plano?.empresa_id || null;
}

// Valida um portal_id vindo do CLIENTE contra a empresa do plano. Endpoint
// publico: sem esta checagem, um cliente pode apontar pro portal de OUTRA
// empresa (burlar trial desligado, template WhatsApp alheio, termo LGPD errado).
// Retorna o id validado ou null (caller cai no fallback por mikrotik).
async function validarPortalDaEmpresa(portalIdInput, empresaId) {
  const id = parseInt(portalIdInput, 10);
  if (!id || !empresaId) return null;
  try {
    const [[row]] = await db.query(
      "SELECT id FROM portais WHERE id = ? AND empresa_id = ? LIMIT 1",
      [id, empresaId]
    );
    return row?.id || null;
  } catch (e) {
    return null;
  }
}

// Resolve portal_id a partir do mikrotik_id. A relacao e mikrotiks.portal_id -> portais.id.
async function resolvePortalIdByMikrotik(mikrotikId, empresaId) {
  if (!mikrotikId) return null;
  try {
    const params = [mikrotikId];
    let sql = "SELECT portal_id FROM mikrotiks WHERE id = ?";
    if (empresaId) {
      sql += " AND empresa_id = ?";
      params.push(empresaId);
    }
    sql += " LIMIT 1";
    const [[row]] = await db.query(sql, params);
    return row?.portal_id || null;
  } catch (e) {
    return null;
  }
}

// IP de origem agrupado: IPv6 por /64 (um dispositivo troca de endereco dentro do prefixo), IPv4 como esta.
function chaveIpOrigem(req) {
  try { return ipKeyGenerator(String(req.ip || "?"), 64); } catch { return String(req.ip || "?"); }
}

// Teto de PIX em aberto: quem gera PIX em loop (ou so para ganhar o acesso gratis do trial a cada um)
// enche `pagamentos` e o QR do provedor. No maximo 5 'aguardando' criados nos ultimos 30 min pelo mesmo
// CPF na empresa. Sem CPF, pelo MAC na empresa. NAO ha mais `OR` entre CPF e MAC: com ele quem conhece o MAC
// de outra pessoa a bloqueava gerando PIX com aquele MAC. `pagamentos.ip` e' o IP informado pelo cliente
// (spoofavel), entao nao serve de fonte para "MAC + mesma origem"; o abuso em serie por origem e' coberto
// pelos tetos por IP real (req.ip) abaixo.
const MAX_PIX_ABERTOS = 5;
async function pixEmAbertoDemais({ empresaId, mac, cpf }) {
  const cpfLimpo = String(cpf || "").replace(/\D/g, "");
  const macLimpo = String(mac || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  let cond; let valor;
  if (cpfLimpo.length === 11) { cond = "REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','') = ?"; valor = cpfLimpo; }
  else if (macLimpo.length === 12) { cond = "LOWER(REPLACE(REPLACE(mac,':',''),'-','')) = ?"; valor = macLimpo; }
  else return false;
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n FROM pagamentos WHERE empresa_id = ? AND status = 'aguardando'
        AND criado_em > DATE_SUB(NOW(), INTERVAL 30 MINUTE) AND ${cond}`,
    [empresaId, valor]
  );
  return Number(r?.n || 0) >= MAX_PIX_ABERTOS;
}

// Teto de PIX CRIADOS por IP de origem (req.ip, IPv6 por /64) e empresa: 30 em 30 min. Em memoria (zera no
// restart). Alto de proposito: varios clientes de um estabelecimento saem pelo mesmo IP publico. Vale para
// PIX Mercado Pago e Asaas (`gerarPagamento`).
const MAX_PIX_CRIADOS_IP = 30;
const JANELA_PIX_IP_MS = 30 * 60 * 1000;
const pixCriadosPorIp = new Map(); // chave -> [timestamps]
function pixIpRecentes(chave) {
  const corte = Date.now() - JANELA_PIX_IP_MS;
  const lista = (pixCriadosPorIp.get(chave) || []).filter((t) => t > corte);
  if (lista.length) pixCriadosPorIp.set(chave, lista); else pixCriadosPorIp.delete(chave);
  return lista;
}
function pixIpRegistrar(chave) {
  const lista = pixIpRecentes(chave);
  lista.push(Date.now());
  pixCriadosPorIp.set(chave, lista);
  if (pixCriadosPorIp.size > 5000) for (const k of pixCriadosPorIp.keys()) pixIpRecentes(k);
}

// Teto de acessos gratis do pix-trial por IP (req.ip, IPv6 por /64) / empresa+portal em 24 h. Em memoria (zera
// no restart do PM2, como dobTentativas): `pagamentos.ip` e' o IP informado pelo cliente (spoofavel), nao
// serve de fonte. Padrao 60 (estabelecimento movimentado: todos saem pelo mesmo IP publico); ajustavel por
// PIX_TRIAL_TETO_IP (inteiro 10-1000). So conta trial efetivamente liberado.
function tetoTrialPorIp() {
  const n = parseInt(process.env.PIX_TRIAL_TETO_IP, 10);
  return Number.isInteger(n) && n >= 10 && n <= 1000 ? n : 60;
}
const MSG_LIMITE_LOCAL = "O acesso temporário não está disponível agora neste local. Pague o PIX usando os dados móveis ou escolha cartão.";
const trialsPorIp = new Map(); // chave -> [timestamps]
function trialIpChave(req, pag) { return `${pag.empresa_id}:${pag.portal_id || 0}:${chaveIpOrigem(req)}`; }
function trialIpRecentes(chave) {
  const corte = Date.now() - 24 * 60 * 60 * 1000;
  const lista = (trialsPorIp.get(chave) || []).filter((t) => t > corte);
  if (lista.length) trialsPorIp.set(chave, lista); else trialsPorIp.delete(chave);
  return lista;
}
function trialIpRegistrar(chave) {
  const lista = trialIpRecentes(chave);
  lista.push(Date.now());
  trialsPorIp.set(chave, lista);
  if (trialsPorIp.size > 5000) { // limpeza: descarta chaves vencidas
    for (const k of trialsPorIp.keys()) trialIpRecentes(k);
  }
}

// ---- PIX retomavel (cliente volta do app do banco) ----
const JANELA_PIX_RETOMAR_MIN = 25; // PIX aguardando: o mesmo codigo continua valendo
const JANELA_PAGO_RETOMAR_MIN = 20; // pagamento recem aprovado: o portal so conecta o aparelho
// soPago: usado quando o cupom nao vale mais (ja foi consumido por este mesmo pagamento): so reconhece o aprovado.
async function buscarPixRetomavel({ empresaId, planoId, mac, cpf, valor, soPago = false }) {
  try {
    const macLimpo = String(mac || "").trim();
    if (!macLimpo || !(await schemaCache.temColuna("pagamentos", "pix_copia_cola"))) return null;
    const cpfLimpo = String(cpf || "").replace(/\D/g, "");
    const condCpf = cpfLimpo.length === 11
      ? "REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','') = ?"
      : "(cpf IS NULL OR cpf = '')";
    const params = [empresaId, planoId, macLimpo];
    if (!soPago) params.push(Number(valor));
    if (cpfLimpo.length === 11) params.push(cpfLimpo);
    params.push(JANELA_PAGO_RETOMAR_MIN);
    if (!soPago) params.push(JANELA_PIX_RETOMAR_MIN);
    const [[r]] = await db.query(
      `SELECT id, status, mp_pagamento_id, pix_copia_cola, pix_qr FROM pagamentos
        WHERE empresa_id = ? AND plano_id = ? AND metodo_pagamento = 'pix' AND LOWER(mac) = LOWER(?)
          ${soPago ? "" : "AND valor = ?"} AND ${condCpf} AND mp_pagamento_id IS NOT NULL
          AND ((status = 'approved' AND criado_em > DATE_SUB(NOW(), INTERVAL ? MINUTE))
            ${soPago ? "" : "OR (status = 'aguardando' AND pix_copia_cola IS NOT NULL AND criado_em > DATE_SUB(NOW(), INTERVAL ? MINUTE))"})
        ORDER BY (status = 'approved') DESC, id DESC LIMIT 1`,
      params
    );
    if (!r) return null;
    if (r.status === "approved") {
      return { ja_pago: true, mp_pagamento_id: r.mp_pagamento_id, pagamento_id: r.id };
    }
    return { qr_code_base64: r.pix_qr, copia_cola: r.pix_copia_cola, mp_pagamento_id: r.mp_pagamento_id, pagamento_id: r.id, retomado: true };
  } catch (err) {
    console.warn("[gerarPagamento PIX] retomada indisponivel:", err.message);
    return null; // melhor gerar um PIX novo do que travar o pagamento
  }
}
async function guardarPixGerado(pagId, copiaCola, qr) {
  try {
    if (!(await schemaCache.temColuna("pagamentos", "pix_copia_cola"))) return;
    await db.query("UPDATE pagamentos SET pix_copia_cola = ?, pix_qr = ? WHERE id = ?", [copiaCola || null, qr || null, pagId]);
  } catch (err) {
    console.warn("[gerarPagamento PIX] nao guardou o PIX:", err.message);
  }
}

// Volta do acesso gratis do PIX: a pagina de status do hotspot leva o cliente para /retomar, que pergunta aqui
// para onde voltar. So devolve um caminho do portal (nunca credenciais): o PIX recente (aguardando ate 25 min,
// ou aprovado ate 20 min) do MESMO aparelho (MAC), numa empresa que e' a do equipamento informado.
exports.retomarPagamento = async (req, res) => {
  try {
    const mac = normalizarMac(req.query.mac);
    const mikrotikId = normalizarId(req.query.mikrotik_id);
    if (!mac || !mikrotikId) return res.json({ caminho: null });
    if (!(await schemaCache.temColuna("pagamentos", "pix_copia_cola"))) return res.json({ caminho: null });
    const [[mk]] = await db.query("SELECT empresa_id FROM mikrotiks WHERE id = ?", [mikrotikId]);
    if (!mk) return res.json({ caminho: null });
    const [[r]] = await db.query(
      `SELECT plano_id, cliente_id, portal_id, ip FROM pagamentos
        WHERE empresa_id = ? AND LOWER(mac) = LOWER(?) AND metodo_pagamento = 'pix' AND plano_id IS NOT NULL
          AND mp_pagamento_id IS NOT NULL
          AND ((status = 'approved' AND criado_em > DATE_SUB(NOW(), INTERVAL ? MINUTE))
            OR (status = 'aguardando' AND pix_copia_cola IS NOT NULL AND criado_em > DATE_SUB(NOW(), INTERVAL ? MINUTE)))
        ORDER BY (status = 'approved') DESC, id DESC LIMIT 1`,
      [mk.empresa_id, mac, JANELA_PAGO_RETOMAR_MIN, JANELA_PIX_RETOMAR_MIN]
    );
    if (!r) return res.json({ caminho: null });
    const q = new URLSearchParams({ mac, mikrotik_id: String(mikrotikId), empresa_id: String(mk.empresa_id) });
    const ip = normalizarIp(r.ip);
    if (ip) q.set("ip", ip);
    if (r.cliente_id) q.set("cliente_id", String(r.cliente_id));
    if (r.portal_id) q.set("portal_id", String(r.portal_id));
    return res.json({ caminho: `/pagamento/${Number(r.plano_id)}?${q.toString()}` });
  } catch (err) {
    console.warn("[retomarPagamento]", err.message);
    return res.json({ caminho: null });
  }
};

exports.gerarPagamento = async (req, res) => {
  const { plano_id, mac, cpf, cliente_id, portal_id: portalIdInput, cupom } = req.body;
  // IP do corpo so vale se for um IP de verdade; invalido vira NULL (AP Intelbras nao manda o IP do cliente)
  const ip = normalizarIp(req.body.ip) || null;
  console.log("[gerarPagamento PIX] body:", { plano_id, cliente_id, portal_id: portalIdInput });

  // O MAC vem do cliente e pode virar username RADIUS (sem CPF): formato invalido e' recusado
  if (mac && !normalizarMac(mac)) return res.status(400).json({ message: "MAC inválido" });

  try {
    const [planos] = await db.query("SELECT * FROM planos WHERE id = ?", [plano_id]);
    const plano = planos[0];

    if (!plano) return res.status(404).json({ message: "Plano não encontrado." });
    // Plano desativado pela empresa nao pode mais ser comprado (o id e' sequencial e publico)
    if (plano.ativo != null && !Number(plano.ativo)) return res.status(404).json({ message: "Plano não encontrado." });
    // Planos internos dos portais gratuitos (LGPD/Lead) nao sao vendidos (mesma regra da lista publica)
    if (planoEhInterno(plano.nome)) return res.status(404).json({ message: "Plano não encontrado." });

    const empresaId = plano.empresa_id;
    // Provedor do PIX por empresa: Efí quando ligada em Integracoes; senao Asaas; senao Mercado Pago.
    const efiCfg = await efi.carregarConfig(empresaId);
    const usarEfi = efi.pixAtivo(efiCfg);
    const asaasCfg = usarEfi ? null : await asaas.carregarConfig(empresaId);
    const usarAsaas = !usarEfi && asaas.pixAtivo(asaasCfg);
    const mpConfig = usarAsaas || usarEfi ? null : await getMpConfig(empresaId);

    if (!usarAsaas && !usarEfi && !mpConfig?.access_token) {
      return res.status(400).json({ message: "Configuração do Mercado Pago não encontrada." });
    }

    // CPF vindo do corpo (publico) precisa ter digitos verificadores validos.
    if (cpf && !validarCPF(String(cpf))) {
      return res.status(400).json({ message: "CPF inválido." });
    }

    // Buscar CPF e telefone do cliente
    let clienteCpf = cpf || null;
    let clienteTelefone = null;
    let clienteNome = null;
    let clienteEmail = null;
    if (cliente_id) {
      // Endpoint publico: o lead tem que ser da empresa do plano (cliente_id e' sequencial)
      const [[cliente]] = await db.query("SELECT cpf, telefone, nome, email FROM leads WHERE id = ? AND empresa_id = ?", [cliente_id, empresaId]);
      if (!clienteCpf && cliente?.cpf) clienteCpf = cliente.cpf.replace(/\D/g, "");
      clienteTelefone = cliente?.telefone || null;
      clienteNome = cliente?.nome || null;
      clienteEmail = cliente?.email || null;
    }
    // O Asaas exige CPF/CNPJ do cliente para gerar o PIX.
    if (usarAsaas && (!clienteCpf || !validarCPF(String(clienteCpf).replace(/\D/g, "")))) {
      return res.status(400).json({ message: "Informe um CPF válido para pagar com PIX." });
    }

    // Pagar pelo CPF de quem tem acesso ativo em outro aparelho troca a senha e funde o
    // tempo dele na conta de quem paga: recusa ANTES de cobrar.
    if (await bloqueiaPagamentoAlheio({ cpf: clienteCpf, mac, empresaId })) {
      return res.status(409).json({ message: MSG_PAGAMENTO_ALHEIO, requer_data_nascimento: true });
    }

    // Cupom: todo o calculo e' do servidor; codigo invalido NAO cai em cobranca cheia (o cliente decide).
    let valorCobrar = Number(plano.valor);
    let cupomAplicado = null;
    if (typeof cupom === "string" && cupom.trim()) {
      const rc = await resolverCupom({ empresaId, plano, codigo: cupom, cpf: clienteCpf, mac, clienteId: cliente_id });
      if (!rc.ok) {
        // Cupom ja consumido pelo PIX que o cliente acabou de pagar: reconhece o pagamento em vez de recusar.
        const pago = await buscarPixRetomavel({ empresaId, planoId: plano.id, mac, cpf: clienteCpf, soPago: true });
        if (pago) return res.json(pago);
        return res.status(400).json({ message: MSG_CUPOM_INVALIDO });
      }
      valorCobrar = rc.valor_final;
      cupomAplicado = rc;
    }

    // Voltou do app do banco com a janela do portal fechada: devolve o MESMO PIX (ou o pagamento ja aprovado)
    // em vez de gerar outro. So vale para o mesmo aparelho (MAC), CPF, plano e valor.
    const retomada = await buscarPixRetomavel({ empresaId, planoId: plano.id, mac, cpf: clienteCpf, valor: valorCobrar });
    if (retomada) return res.json(retomada);

    if (await pixEmAbertoDemais({ empresaId, mac, cpf: clienteCpf })) {
      return res.status(429).json({ message: "Você já tem vários PIX em aberto. Pague um deles ou aguarde alguns minutos para gerar outro." });
    }
    // Teto por origem (IP real, IPv6 por /64) e empresa: contorna quem troca CPF e MAC a cada PIX.
    const chavePixIp = `${empresaId}:${chaveIpOrigem(req)}`;
    if (pixIpRecentes(chavePixIp).length >= MAX_PIX_CRIADOS_IP) {
      return res.status(429).json({ message: "Muitas solicitações de PIX deste local. Aguarde alguns minutos e tente novamente." });
    }

    // Prioriza portal_id explicito (vindo do redirect entre portais), VALIDADO
    // contra a empresa do plano (endpoint publico — nunca confiar no body).
    // Fallback: resolver via mikrotiks.portal_id (caminho direto sem redirect).
    const portalIdPix = (await validarPortalDaEmpresa(portalIdInput, empresaId))
      || await resolvePortalIdByMikrotik(plano.mikrotik_id, empresaId);

    const payerEmail = usarAsaas || usarEfi ? null : resolvePayerEmail(mpConfig);

    // 1. INSERT pagamento ANTES de chamar MP (igual o cartao faz).
    //    Permite usar o id interno como external_reference e o webhook
    //    consegue casar via match no formato `pag_X_emp_Y` mesmo se a
    //    request travar entre o POST do MP e o INSERT.
    const [insertPix] = await db.query(`
      INSERT INTO pagamentos (empresa_id, cliente_id, plano_id, ip, mac, cpf, nome_plano, valor, status, metodo_pagamento, portal_id, telefone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'aguardando', 'pix', ?, ?)
    `, [empresaId, cliente_id || null, plano.id, ip, mac, clienteCpf, plano.nome, valorCobrar, portalIdPix, clienteTelefone]);
    const pagId = insertPix.insertId;
    pixIpRegistrar(chavePixIp);
    if (cupomAplicado) {
      if (cupomAplicado.indicacao) await vincularIndicacao(pagId, cupomAplicado, clienteCpf); // codigo de indicacao (sem cupom_id)
      else await db.query("UPDATE pagamentos SET cupom_id = ?, valor_original = ? WHERE id = ?", [cupomAplicado.cupom.id, cupomAplicado.valor_original, pagId]);
    }

    if (usarEfi) {
      try {
        const txid = efi.gerarTxid(pagId, empresaId);
        // O txid fica em mp_pagamento_id ANTES de criar a cobranca: se a resposta se perder, o webhook ainda casa.
        await db.query("UPDATE pagamentos SET mp_pagamento_id = ?, gateway = 'efi' WHERE id = ?", [txid, pagId]);
        const cobranca = await efi.criarCobrancaPix(efiCfg, {
          txid,
          valor: valorCobrar / 100,
          descricao: plano.nome,
          referencia: efi.referenciaDe(pagId, empresaId),
          cpf: clienteCpf,
          nome: clienteNome,
        });
        return res.json({
          qr_code_base64: cobranca.qr_code_base64,
          copia_cola: cobranca.copia_cola,
          mp_pagamento_id: txid,
          pagamento_id: pagId,
        });
      } catch (err) {
        console.error("Erro ao gerar pagamento Efi:", err.message);
        await db.query("UPDATE pagamentos SET status = 'rejected', observacao = ? WHERE id = ?", [String(err.message).slice(0, 250), pagId]);
        // Recusa da Efí (4xx: chave/valor/CPF) traz o motivo; falha de rede ou 5xx segue generica.
        const recusa = err && err.status && err.status >= 400 && err.status < 500 && err.status !== 401 ? ` Motivo: ${String(err.message).slice(0, 160)}` : "";
        return res.status(502).json({ message: `Não foi possível gerar o PIX.${recusa || " Tente novamente em instantes."}` });
      }
    }

    if (usarAsaas) {
      try {
        const customer = await asaas.obterOuCriarCliente(asaasCfg, {
          cpf: String(clienteCpf).replace(/\D/g, ""), nome: clienteNome, email: clienteEmail,
        });
        const cobranca = await asaas.criarCobrancaPix(asaasCfg, {
          customer,
          valor: valorCobrar / 100,
          descricao: plano.nome,
          referencia: `pag_${pagId}_emp_${empresaId}`,
          vencimento: asaas.hojeBrasilia(),
        });
        // O id da cobranca fica em mp_pagamento_id: status/trial/polling do portal casam por essa coluna.
        await db.query("UPDATE pagamentos SET mp_pagamento_id = ?, gateway = 'asaas' WHERE id = ?", [cobranca.id, pagId]);
        await guardarPixGerado(pagId, cobranca.copia_cola, cobranca.qr_code_base64);
        return res.json({
          qr_code_base64: cobranca.qr_code_base64,
          copia_cola: cobranca.copia_cola,
          mp_pagamento_id: cobranca.id,
          pagamento_id: pagId,
        });
      } catch (err) {
        console.error("Erro ao gerar pagamento Asaas:", err.message);
        await db.query("UPDATE pagamentos SET status = 'rejected', observacao = ? WHERE id = ?", [String(err.message).slice(0, 250), pagId]);
        // Recusa do Asaas (4xx: CPF/valor/chave) traz o motivo; falha de rede ou 5xx segue generica.
        const recusa = err && err.status && err.status >= 400 && err.status < 500 ? ` Motivo: ${String(err.message).slice(0, 160)}` : "";
        return res.status(502).json({ message: `Não foi possível gerar o PIX.${recusa || " Tente novamente em instantes."}` });
      }
    }

    // 2. Monta notification_url baseado no host do request.
    //    CRITICO em multi-tenant: master e aluno podem usar a mesma conta MP,
    //    mas o painel da aplicacao MP so aceita 1 webhook URL global. Sem este
    //    campo no body, o MP usa a URL global do painel - se ela aponta pro
    //    master, o aluno NUNCA recebe webhook do PIX.
    //    Doc: https://www.mercadopago.com.br/developers/pt/docs/your-integrations/notifications/webhooks
    const baseUrl = baseUrlPublica(req);

    // 3. POST /v1/payments com notification_url e external_reference contendo o id interno
    const response = await axios.post(
      "https://api.mercadopago.com/v1/payments",
      {
        transaction_amount: valorCobrar / 100,
        description: plano.nome,
        payment_method_id: "pix",
        external_reference: `pag_${pagId}_emp_${empresaId}`,
        notification_url: `${baseUrl}/api/pagamentos/notificacao`,
        payer: {
          email: payerEmail
        }
      },
      {
        headers: {
          Authorization: `Bearer ${mpConfig.access_token}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": uuidv4()
        },
      }
    );

    const { qr_code_base64, qr_code } = response.data.point_of_interaction.transaction_data;
    const mpPagamentoId = response.data.id;

    // 4. UPDATE com o mp_pagamento_id retornado pelo MP
    await db.query(
      "UPDATE pagamentos SET mp_pagamento_id = ? WHERE id = ?",
      [mpPagamentoId, pagId]
    );

    await guardarPixGerado(pagId, qr_code, qr_code_base64);
    res.json({
      qr_code_base64,
      copia_cola: qr_code,
      mp_pagamento_id: mpPagamentoId,
      pagamento_id: pagId,  // id interno, usado pro pix-trial endpoint
    });
  } catch (error) {
    console.error("Erro ao gerar pagamento:", error.response?.data || error.message);
    res.status(500).json({ message: "Erro ao gerar pagamento." });
  }
};

// Mapa de status_detail do Mercado Pago para mensagens PT-BR amigaveis.
// Lista completa baseada na doc oficial:
// https://www.mercadopago.com/developers/pt/docs/checkout-api-payments/response-handling/collection-results
const MP_ERROR_MESSAGES = {
  accredited: "Pagamento aprovado.",
  pending_contingency: "Pagamento em processamento. Em instantes voce recebera o resultado.",
  pending_review_manual: "Pagamento em revisao manual.",
  cc_rejected_bad_filled_card_number: "Numero do cartao incorreto. Verifique e tente novamente.",
  cc_rejected_bad_filled_date: "Data de validade incorreta.",
  cc_rejected_bad_filled_security_code: "Codigo de seguranca (CVV) incorreto.",
  cc_rejected_bad_filled_other: "Verifique os dados do cartao.",
  cc_rejected_blacklist: "Nao foi possivel processar o pagamento.",
  cc_rejected_call_for_authorize: "Voce precisa autorizar este pagamento com seu banco.",
  cc_rejected_card_disabled: "Cartao desabilitado. Ligue para o banco para ativar.",
  cc_rejected_card_error: "Nao conseguimos processar este cartao.",
  cc_rejected_duplicated_payment: "Voce ja efetuou um pagamento com esses dados. Aguarde alguns minutos ou use outro cartao.",
  cc_rejected_high_risk: "Pagamento recusado por seguranca. Tente outro cartao ou meio de pagamento.",
  cc_rejected_insufficient_amount: "Saldo insuficiente no cartao.",
  cc_rejected_invalid_installments: "Este cartao nao processa pagamentos parcelados.",
  cc_rejected_max_attempts: "Voce excedeu o numero de tentativas. Tente outro cartao ou aguarde.",
  cc_rejected_other_reason: "Pagamento recusado pela operadora do cartao.",
};
const MP_ERROR_FALLBACK = "Pagamento recusado. Tente outro cartao ou meio de pagamento.";

// Cache em memoria do BIN lookup. TTL 24h. Chave inclui amount pq o endpoint
// /payment_methods/installments e o unico que filtra de fato por BIN, e ele
// exige amount > min_allowed_amount.
const BIN_CACHE = new Map();
const BIN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// Busca payment_method_id e issuer_id a partir dos primeiros 6 digitos do cartao.
// Doc: GET /v1/payment_methods/installments?bin=XXXXXX&amount=Y&public_key=...
// (esse endpoint, ao contrario de /payment_methods/search, filtra de verdade por BIN
//  e retorna apenas o meio de pagamento daquele BIN especifico).
// Retorna { payment_method_id, issuer_id, payment_type_id } ou lanca erro.
async function lookupBin(bin, amount, publicKey) {
  if (!bin || bin.length < 6) {
    throw new Error("BIN invalido (precisa de 6 digitos).");
  }
  const cacheKey = bin;
  const cached = BIN_CACHE.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < BIN_CACHE_TTL_MS) {
    return cached.value;
  }

  const url = `https://api.mercadopago.com/v1/payment_methods/installments?bin=${encodeURIComponent(bin)}&amount=${encodeURIComponent(amount)}&public_key=${encodeURIComponent(publicKey)}`;
  const resp = await axios.get(url, { timeout: 5000 });

  const results = Array.isArray(resp.data) ? resp.data : [];
  // Preferir credit_card se houver mais de um (debito + credito).
  const credit = results.find(r => r.payment_type_id === "credit_card") || results[0];
  if (!credit) {
    throw new Error("Bandeira do cartao nao suportada.");
  }
  const issuerIdRaw = credit.issuer?.id;
  const issuerIdNum = issuerIdRaw != null ? parseInt(issuerIdRaw, 10) : null;
  const value = {
    payment_method_id: credit.payment_method_id,
    issuer_id: Number.isFinite(issuerIdNum) ? issuerIdNum : null,
    payment_type_id: credit.payment_type_id || "credit_card",
  };
  if (!value.payment_method_id) {
    throw new Error("Bandeira do cartao nao suportada.");
  }
  BIN_CACHE.set(cacheKey, { ts: Date.now(), value });
  return value;
}

// Divide nome em first_name (1o token) e last_name (resto). Sem allocations exoticas.
function splitNome(nomeCompleto) {
  const partes = (nomeCompleto || "").trim().split(/\s+/);
  if (partes.length === 0 || partes[0] === "") return { first_name: "", last_name: "" };
  if (partes.length === 1) return { first_name: partes[0], last_name: partes[0] };
  return { first_name: partes[0], last_name: partes.slice(1).join(" ") };
}

// Helper: busca config MP e access_token por empresa
async function getMpConfig(empresaId) {
  const [[empresaConfig]] = await db.query(
    "SELECT config_json FROM empresa_configs WHERE empresa_id = ? AND config_type = 'mercadopago'",
    [empresaId]
  );
  if (empresaConfig) {
    const cfg = typeof empresaConfig.config_json === 'string'
      ? JSON.parse(empresaConfig.config_json)
      : empresaConfig.config_json;
    return cfg;
  }
  // Fallback legada
  const config = await getConfig(empresaId);
  return config ? { access_token: config.access_token, public_key: config.public_key } : null;
}

// Helper: resolve email do pagador
function resolvePayerEmail(mpConfig) {
  if (mpConfig?.email_pagador) return mpConfig.email_pagador.trim();
  return "comprador@pagamento.com";
}

// Proxy do endpoint de device sessions do MP. Existe porque o walled garden
// do captive portal so libera o primeiro dominio - api.mercadopago.com fica
// bloqueado no celular do cliente. O frontend chama esse endpoint (mesmo
// dominio do portal, ja na walled garden) e o backend repassa pro MP.
//
// Endpoints proxyed:
//   POST /api/pagamentos/mp-device-session/web_device
//   POST /api/pagamentos/mp-device-session/anonymous_device_session
exports.proxyDeviceSession = async (req, res) => {
  const tipo = req.params.tipo;
  if (tipo !== "web_device" && tipo !== "anonymous_device_session") {
    return res.status(400).json({ error: "tipo invalido" });
  }
  try {
    const url = `https://api.mercadopago.com/v1/device_sessions/${tipo}`;
    // Encaminha User-Agent e Accept-Language do cliente real pra que o MP
    // veja a sessao como originada do browser do usuario, nao do servidor.
    // Cuidado: NAO encaminhar X-Forwarded-For com IPs invalidos (::1, 10.x do
    // hotspot, 127.x) - o MP devolve 500 nesse caso. So encaminha IPv4 publico.
    const fwdHeaders = { "Content-Type": "application/json" };
    if (req.headers["user-agent"]) fwdHeaders["User-Agent"] = req.headers["user-agent"];
    if (req.headers["accept-language"]) fwdHeaders["Accept-Language"] = req.headers["accept-language"];

    const xff = (req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const isPublicIPv4 = (ip) => {
      if (!ip || !/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
      const [a, b] = ip.split(".").map(Number);
      if (a === 10) return false;                          // 10.0.0.0/8
      if (a === 127) return false;                         // loopback
      if (a === 172 && b >= 16 && b <= 31) return false;   // 172.16.0.0/12
      if (a === 192 && b === 168) return false;            // 192.168.0.0/16
      if (a === 169 && b === 254) return false;            // link-local
      if (a === 0 || a >= 224) return false;               // 0/8, multicast/reserved
      return true;
    };
    if (isPublicIPv4(xff)) fwdHeaders["X-Forwarded-For"] = xff;

    const mpResp = await axios.post(url, req.body || {}, {
      headers: fwdHeaders,
      timeout: 8000,
      validateStatus: () => true,
    });
    res.status(mpResp.status).json(mpResp.data);
  } catch (err) {
    console.error("proxyDeviceSession erro:", err.message);
    res.status(502).json({ error: "proxy falhou" });
  }
};

exports.obterPublicKey = async (req, res) => {
  try {
    const { empresa_id } = req.query;
    if (!empresa_id) return res.status(400).json({ message: "empresa_id obrigatorio." });

    const cfg = await getMpConfig(empresa_id);
    if (!cfg?.public_key) {
      return res.status(404).json({ message: "Public key nao configurada." });
    }
    res.json({ public_key: cfg.public_key });
  } catch (error) {
    console.error("Erro ao obter public key:", error.message);
    res.status(500).json({ message: "Erro ao obter configuracao." });
  }
};

exports.gerarPagamentoCartao = async (req, res) => {
  const {
    card_number,
    cardholder_name,
    expiration_month,
    expiration_year,
    security_code,
    identification_number,
    plano_id,
    mac,
    cpf,
    cliente_id,
    cupom,
    device_session_id,
    portal_id: portalIdInput,
    cep,
    numero_endereco,
    payment_token,
  } = req.body;

  const ip = normalizarIp(req.body.ip) || null; // invalido vira NULL (nao e' erro)
  console.log("💳 gerarPagamentoCartao body:", { plano_id, cliente_id });

  // 1. Validacao de input
  //
  // IMPORTANTE: existem DOIS CPFs distintos nesse fluxo:
  //   - cardholderCpf: CPF do TITULAR DO CARTAO (obrigatorio pelo MP no token).
  //                    Pode ser diferente do cliente (ex: filho usa cartao do pai).
  //                    So e' usado no /v1/card_tokens como cardholder.identification.
  //   - clienteCpf:    CPF do LEAD (cliente_id). E' o que vira username no RADIUS,
  //                    fica gravado em pagamentos.cpf, e e' passado pro liberarUsuario.
  //                    Resolvido APOS buscar o lead (mais abaixo).
  // Nao confundir: se misturar, a Laura recebe no WhatsApp dela o CPF do pai como login.
  const cardDigits = (card_number || "").replace(/\D/g, "");
  const cvv = (security_code || "").trim();
  const nome = (cardholder_name || "").trim();
  const cardholderCpf = (identification_number || cpf || "").replace(/\D/g, "");
  const expMonth = parseInt(expiration_month, 10);
  const expYearRaw = parseInt(expiration_year, 10);
  const expYear = expYearRaw < 100 ? 2000 + expYearRaw : expYearRaw;

  // Efí: o navegador do cliente troca o cartao por um payment_token direto com a Efí; o numero, a validade
  // e o CVV NAO chegam a este servidor (so o token, o nome e o CPF do titular).
  const tokenEfi = typeof payment_token === "string" && efi.PAYMENT_TOKEN.test(payment_token) ? payment_token : null;
  if (payment_token != null && payment_token !== "" && !tokenEfi) {
    return res.status(400).json({ message: "Dados do cartao invalidos." });
  }
  if (!tokenEfi) {
    if (cardDigits.length < 13 || cardDigits.length > 19) {
      return res.status(400).json({ message: "Numero do cartao invalido." });
    }
    if (!cvv || cvv.length < 3 || cvv.length > 4) {
      return res.status(400).json({ message: "CVV invalido." });
    }
    if (!expMonth || expMonth < 1 || expMonth > 12) {
      return res.status(400).json({ message: "Mes de validade invalido." });
    }
    if (!expYear || expYear < 2024 || expYear > 2099) {
      return res.status(400).json({ message: "Ano de validade invalido." });
    }
  }
  if (!nome || nome.length < 2) {
    return res.status(400).json({ message: "Nome no cartao obrigatorio." });
  }
  if (cardholderCpf.length !== 11) {
    return res.status(400).json({ message: "CPF invalido." });
  }
  if (!plano_id) {
    return res.status(400).json({ message: "Plano nao informado." });
  }
  // O MAC vem do cliente e pode virar username RADIUS (sem CPF): formato invalido e' recusado
  if (mac && !normalizarMac(mac)) return res.status(400).json({ message: "MAC inválido" });

  let pagId = null;
  try {
    // 2. Buscar plano + config MP
    const [planos] = await db.query("SELECT * FROM planos WHERE id = ?", [plano_id]);
    const plano = planos[0];
    if (!plano) return res.status(404).json({ message: "Plano nao encontrado." });
    // Plano desativado pela empresa nao pode mais ser comprado
    if (plano.ativo != null && !Number(plano.ativo)) return res.status(404).json({ message: "Plano nao encontrado." });
    // Planos internos dos portais gratuitos (LGPD/Lead) nao sao vendidos (mesma regra da lista publica)
    if (planoEhInterno(plano.nome)) return res.status(404).json({ message: "Plano nao encontrado." });

    const empresaId = plano.empresa_id;
    // Cartao pela Efí ou pelo Asaas quando ligados em Integracoes (nessa ordem); senao Mercado Pago.
    const efiCfg = await efi.carregarConfig(empresaId);
    const usarEfi = efi.cartaoAtivo(efiCfg);
    const asaasCfg = usarEfi ? null : await asaas.carregarConfig(empresaId);
    const usarAsaas = !usarEfi && asaas.cartaoAtivo(asaasCfg);
    const mpConfig = usarAsaas || usarEfi ? null : await getMpConfig(empresaId);
    if (!usarAsaas && !usarEfi && (!mpConfig?.access_token || !mpConfig?.public_key)) {
      return res.status(400).json({ message: "Configuracao do Mercado Pago nao encontrada." });
    }
    // O formulario tem que ser o do provedor ligado: token so na Efí, dados do cartao so nos outros.
    if (usarEfi ? !tokenEfi : !!tokenEfi) {
      return res.status(400).json({ message: "Nao foi possivel validar o cartao. Atualize a pagina e tente novamente." });
    }

    let valorReais = parseFloat(plano.valor) / 100;
    let valorCobrar = Number(plano.valor);
    let cupomAplicado = null;

    // Resolver email do pagador: prioridade lead (real) > config (placeholder) > fallback.
    // Email real do comprador melhora muito a aprovacao do antifraude.
    let payerEmail = usarAsaas || usarEfi ? null : resolvePayerEmail(mpConfig);
    let leadInfo = null;
    if (cliente_id) {
      try {
        const [[lead]] = await db.query(
          "SELECT id, nome, email, cpf, telefone FROM leads WHERE id = ? AND empresa_id = ? LIMIT 1",
          [cliente_id, empresaId]
        );
        if (lead) {
          leadInfo = lead;
          if (lead.email && lead.email.includes("@")) payerEmail = lead.email.trim();
        }
      } catch (e) {
        console.warn("nao foi possivel buscar lead:", e.message);
      }
    }

    const { first_name, last_name } = splitNome(nome);

    // Asaas exige no titular: e-mail, CEP, numero do endereco e telefone.
    const cepDigits = String(cep || "").replace(/\D/g, "");
    const numeroEnd = String(numero_endereco || "").trim().slice(0, 10);
    const telDigits = String(leadInfo?.telefone || "").replace(/\D/g, "");
    if (usarAsaas) {
      if (cepDigits.length !== 8) return res.status(400).json({ message: "CEP invalido." });
      if (!numeroEnd) return res.status(400).json({ message: "Informe o numero do endereco." });
      if (!payerEmail) return res.status(400).json({ message: "E-mail do cadastro obrigatorio para pagar com cartao." });
      if (telDigits.length < 10) return res.status(400).json({ message: "Telefone do cadastro obrigatorio para pagar com cartao." });
    }

    // Resolver portal_id: prioriza o explicito (redirect entre portais),
    // VALIDADO contra a empresa do plano (endpoint publico).
    // Fallback pro mikrotiks.portal_id (caminho legado direto).
    const portalIdPagto = (await validarPortalDaEmpresa(portalIdInput, empresaId))
      || await resolvePortalIdByMikrotik(plano.mikrotik_id, empresaId);
    const telefonePagto = leadInfo?.telefone || null;

    // CPF do CLIENTE (identidade no sistema):
    //   - Se existe lead, usa o CPF do lead (Laura, por exemplo).
    //   - Se nao existe lead, cai pro CPF do form (pode ser que o usuario nao passou
    //     por CadastroCliente, ex: portal antigo). Ai o CPF do cartao vira identidade.
    const clienteCpf = (leadInfo?.cpf || cardholderCpf || "").replace(/\D/g, "") || null;

    // Mesma trava do PIX: nao cobrar quem paga pelo CPF de um acesso ativo em outro aparelho.
    if (await bloqueiaPagamentoAlheio({ cpf: clienteCpf, mac, empresaId })) {
      return res.status(409).json({ message: MSG_PAGAMENTO_ALHEIO, requer_data_nascimento: true });
    }

    // Cupom (calculo so no servidor): invalido = recusa antes de cobrar, nunca cobranca cheia silenciosa.
    if (typeof cupom === "string" && cupom.trim()) {
      const rc = await resolverCupom({ empresaId, plano, codigo: cupom, cpf: clienteCpf, mac, clienteId: cliente_id });
      if (!rc.ok) return res.status(400).json({ message: MSG_CUPOM_INVALIDO });
      valorCobrar = rc.valor_final;
      valorReais = valorCobrar / 100;
      cupomAplicado = rc;
    }

    // 3. INSERT pagamento aguardando ANTES de qualquer chamada ao MP
    //    (assim temos o id interno pra usar como external_reference; o webhook
    //    consegue casar mesmo se a request travar entre /payments e o INSERT).
    //    Gravamos o CPF do CLIENTE (lead), nao o do titular do cartao.
    const [insertResult] = await db.query(
      `INSERT INTO pagamentos (empresa_id, cliente_id, plano_id, ip, mac, cpf, pagador_cpf, nome_plano, valor, status, metodo_pagamento, portal_id, telefone)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'aguardando', 'cartao', ?, ?)`,
      // pagador_cpf = CPF do TITULAR DO CARTAO (informado no formulario): so confirma o CPF do
      // cadastro se for o mesmo (pai pagando pelo filho nao confirma o CPF do filho).
      [empresaId, cliente_id || null, plano.id, ip, mac, clienteCpf, cardholderCpf || null, plano.nome, valorCobrar, portalIdPagto, telefonePagto]
    );
    pagId = insertResult.insertId;
    if (cupomAplicado) {
      if (cupomAplicado.indicacao) await vincularIndicacao(pagId, cupomAplicado, clienteCpf); // codigo de indicacao (sem cupom_id)
      else await db.query("UPDATE pagamentos SET cupom_id = ?, valor_original = ? WHERE id = ?", [cupomAplicado.cupom.id, cupomAplicado.valor_original, pagId]);
    }

    if (usarEfi) {
      let chargeId = null;
      try {
        const cobranca = await efi.criarCobrancaCartao(efiCfg, {
          valorCentavos: valorCobrar,
          descricao: plano.nome,
          referencia: efi.referenciaDe(pagId, empresaId),
          paymentToken: tokenEfi,
          // Titular do CARTAO (pode ser diferente do cliente do hotspot)
          titular: { nome, cpf: cardholderCpf, email: payerEmail, telefone: telDigits },
          notificationUrl: `${baseUrlPublica(req)}/api/pagamentos/efi/notificacao/${await efi.obterOuCriarWebhookToken(empresaId)}`,
        });
        chargeId = cobranca.id;
        await db.query("UPDATE pagamentos SET mp_pagamento_id = ?, gateway = 'efi' WHERE id = ?", [chargeId, pagId]);

        if (efi.STATUS_CARTAO_RECUSADO.includes(cobranca.status)) {
          await db.query("UPDATE pagamentos SET status = 'rejected', observacao = ? WHERE id = ?", [cobranca.motivo || "recusado", pagId]);
          return res.status(400).json({ status: "rejected", message: cobranca.motivo || "Pagamento recusado. Confira os dados ou use outro cartao." });
        }
        if (efi.STATUS_CARTAO_PAGO.includes(cobranca.status)) {
          // Nunca pela resposta da criacao: a cobranca e' relida na Efí (valor e referencia) antes de liberar.
          const { resultado, cred } = await confirmarEfiComCredencial(pagId);
          if (resultado === "approved") {
            const finalUsername = cred?.username || await resolverUsername(empresaId, clienteCpf || mac);
            // Username por MAC (sem CPF) com sessao aberta: nunca devolve a senha existente (ver liberarUsuario).
            const jaConectadoEfi = cred ? !!cred.ja_conectado : await macJaConectado({ cpf: clienteCpf, username: finalUsername });
            let senha = cred?.password || null;
            if (!senha && !jaConectadoEfi) {
              try { senha = await obterSenhaRadius(finalUsername, { pagamentoId: pagId }); } catch (e) { /* tenta o polling */ }
            }
            if (senha || jaConectadoEfi) {
              const [mk] = await db.query("SELECT m.end_hotspot, m.ip FROM mikrotiks m WHERE m.id = ? LIMIT 1", [plano.mikrotik_id]);
              return res.json({
                status: "approved",
                gateway: mk[0]?.end_hotspot || mk[0]?.ip || null,
                username: finalUsername,
                ...(jaConectadoEfi ? { ja_conectado: true } : { password: senha }),
                mp_pagamento_id: chargeId,
                gateway_info: await montarGatewayInfo({ mikrotik_id: plano.mikrotik_id, empresa_id: empresaId, mac, username: finalUsername }),
                ...(await tratarSessaoAtiva({ username: finalUsername, mac, empresaId, manterMesmoAparelho: true })),
              });
            }
          }
        }
        // Em analise (ou liberacao ja feita por outro caminho): o portal acompanha por /status
        return res.json({ status: "pending", mp_pagamento_id: chargeId, message: "Pagamento em processamento. Aguarde..." });
      } catch (err) {
        console.error("Erro ao cobrar cartao na Efí:", err.message);
        // Cobranca ja criada: o erro foi depois dela; o portal acompanha por /status (nao marca recusado).
        if (chargeId) return res.json({ status: "pending", mp_pagamento_id: chargeId, message: "Pagamento em processamento. Aguarde..." });
        await db.query("UPDATE pagamentos SET status = 'rejected', observacao = ? WHERE id = ?", [String(err.message).slice(0, 250), pagId]);
        if (err.name === "EfiError" && err.status >= 400 && err.status < 500 && err.status !== 401) {
          return res.status(400).json({ status: "rejected", message: err.message });
        }
        return res.status(502).json({ message: "Nao foi possivel processar o cartao. Tente novamente em instantes." });
      }
    }

    if (usarAsaas) {
      try {
        const customer = await asaas.obterOuCriarCliente(asaasCfg, { cpf: clienteCpf || cardholderCpf, nome: leadInfo?.nome, email: payerEmail });
        const cobranca = await asaas.criarCobrancaCartao(asaasCfg, {
          customer,
          valor: valorReais,
          descricao: plano.nome,
          referencia: `pag_${pagId}_emp_${empresaId}`,
          vencimento: asaas.hojeBrasilia(),
          cartao: { nome, numero: cardDigits, mes: String(expMonth).padStart(2, "0"), ano: String(expYear), cvv },
          // Titular do CARTAO (pode ser diferente do cliente do hotspot)
          titular: { nome, email: payerEmail, cpf: cardholderCpf, cep: cepDigits, numeroEndereco: numeroEnd, telefone: telDigits },
          ipCliente: req.ip,
        });
        await db.query("UPDATE pagamentos SET mp_pagamento_id = ?, gateway = 'asaas' WHERE id = ?", [cobranca.id, pagId]);

        if (asaas.STATUS_PAGO.includes(cobranca.status)) {
          const { resultado, cred } = await confirmarComCredencial(pagId);
          if (resultado === "approved") {
            const finalUsername = cred?.username || await resolverUsername(empresaId, clienteCpf || mac);
            // Username por MAC (sem CPF) com sessao aberta: nunca devolve a senha existente (ver liberarUsuario).
            const jaConectadoAsaas = cred ? !!cred.ja_conectado : await macJaConectado({ cpf: clienteCpf, username: finalUsername });
            let senha = cred?.password || null;
            if (!senha && !jaConectadoAsaas) {
              try { senha = await obterSenhaRadius(finalUsername, { pagamentoId: pagId }); } catch (e) { /* tenta o polling */ }
            }
            if (senha || jaConectadoAsaas) {
              const [mk] = await db.query("SELECT m.end_hotspot, m.ip FROM mikrotiks m WHERE m.id = ? LIMIT 1", [plano.mikrotik_id]);
              return res.json({
                status: "approved",
                gateway: mk[0]?.end_hotspot || mk[0]?.ip || null,
                username: finalUsername,
                ...(jaConectadoAsaas ? { ja_conectado: true } : { password: senha }),
                mp_pagamento_id: cobranca.id,
                gateway_info: await montarGatewayInfo({ mikrotik_id: plano.mikrotik_id, empresa_id: empresaId, mac, username: finalUsername }),
                ...(await tratarSessaoAtiva({ username: finalUsername, mac, empresaId, manterMesmoAparelho: true })),
              });
            }
          }
        }
        // Em analise (ou liberacao ja feita por outro caminho): o portal acompanha por /status
        return res.json({ status: "pending", mp_pagamento_id: cobranca.id, message: "Pagamento em processamento. Aguarde..." });
      } catch (err) {
        console.error("Erro ao cobrar cartao no Asaas:", err.message);
        await db.query("UPDATE pagamentos SET status = 'rejected', observacao = ? WHERE id = ?", [String(err.message).slice(0, 250), pagId]);
        if (err.name === "AsaasError" && err.status === 400) {
          return res.status(400).json({ status: "rejected", message: err.message });
        }
        return res.status(502).json({ message: "Nao foi possivel processar o cartao. Tente novamente em instantes." });
      }
    }

    // 4. BIN lookup -> payment_method_id + issuer_id (obrigatorios pela doc)
    const bin = cardDigits.slice(0, 6);
    let binInfo;
    try {
      binInfo = await lookupBin(bin, valorReais, mpConfig.public_key);
    } catch (binErr) {
      console.error("💳 BIN lookup falhou:", binErr.message);
      await db.query("UPDATE pagamentos SET status = 'rejected', observacao = ? WHERE id = ?",
        [`bin_lookup: ${binErr.message}`, pagId]);
      return res.status(400).json({ message: binErr.message });
    }

    // 5. Criar card token (server-side, public_key na query string)
    const tokenResponse = await axios.post(
      `https://api.mercadopago.com/v1/card_tokens?public_key=${encodeURIComponent(mpConfig.public_key)}`,
      {
        card_number: cardDigits,
        security_code: cvv,
        expiration_month: expMonth,
        expiration_year: expYear,
        cardholder: {
          name: nome,
          // CPF do TITULAR DO CARTAO (nao do cliente). Pode ser diferente quando
          // o cliente usa cartao de terceiro (ex: filho usando cartao do pai).
          identification: { type: "CPF", number: cardholderCpf },
        },
      },
      { headers: { "Content-Type": "application/json" }, timeout: 15000 }
    );

    const cardToken = tokenResponse.data?.id;
    if (!cardToken) {
      await db.query("UPDATE pagamentos SET status = 'rejected', observacao = 'token_vazio' WHERE id = ?", [pagId]);
      return res.status(400).json({ message: "Erro ao validar dados do cartao." });
    }

    // 6. Criar pagamento.
    //
    //    LICOES APRENDIDAS (gravadas em sangue, NAO mexer sem entender):
    //
    //    1. NAO enviar `additional_info.ip_address` - o IP do hotspot e privado
    //       (10.x) e o antifraude do MP marca como suspeito, derrubando aprovacao.
    //
    //    2. NAO enviar `payer.first_name`, `payer.last_name`, `payer.identification`
    //       no body do /v1/payments. O MP IGNORA esses campos no payment quando
    //       voce usa um token (ele usa o cardholder do token como fonte da verdade).
    //       Se voce envia algo divergente, o antifraude marca como suspeito.
    //       Validado em 2026-04-08 com cc_rejected_high_risk: a resposta da API
    //       devolveu payer.first_name=null, identification=null - prova que MP
    //       descarta esses campos. Tudo que importa pro payer e' o EMAIL.
    //
    //    3. NAO enviar `additional_info.payer` (mesmo motivo do item 2 - duplica
    //       o cardholder e quebra antifraude).
    //
    //    4. SIM enviar `payment_method_id` e `issuer_id` do BIN lookup - a doc
    //       lista como obrigatorios e a falta deles deixa o MP "adivinhando".
    //
    //    5. SIM enviar `additional_info.items[]` - dados do produto sao OK
    //       e ajudam o antifraude.
    //
    //    6. Email do pagador deve ser real. Se cliente_id veio na request, usar
    //       o email do lead. Email placeholder com dominio fake aciona antifraude.
    const baseUrl = baseUrlPublica(req);

    const paymentBody = {
      transaction_amount: valorReais,
      token: cardToken,
      description: plano.nome,
      installments: 1,
      payment_method_id: binInfo.payment_method_id,
      issuer_id: binInfo.issuer_id || undefined,
      statement_descriptor: "HOTSPOT WIFI",
      external_reference: `pag_${pagId}_emp_${empresaId}`,
      notification_url: `${baseUrl}/api/pagamentos/notificacao`,
      capture: true,
      binary_mode: false,
      payer: {
        email: payerEmail,
      },
      additional_info: {
        items: [{
          id: String(plano.id),
          title: plano.nome,
          description: `Acesso WiFi ${plano.duracao_minutos || 60} min`,
          category_id: "services",
          quantity: 1,
          unit_price: valorReais,
        }],
      },
    };

    // Device session id do MP security.js (frontend). E o maior fator unico
    // de aprovacao do antifraude segundo a doc - sem ele o tracking_id fica
    // "security:none" e tudo cai em high_risk em modo producao.
    if (device_session_id) {
      paymentBody.metadata = { device_session_id };
    }

    const paymentHeaders = {
      Authorization: `Bearer ${mpConfig.access_token}`,
      "Content-Type": "application/json",
      "X-Idempotency-Key": uuidv4(),
    };
    if (device_session_id) {
      paymentHeaders["X-meli-session-id"] = device_session_id;
    }

    const response = await axios.post(
      "https://api.mercadopago.com/v1/payments",
      paymentBody,
      { headers: paymentHeaders, timeout: 30000 }
    );

    const mpPagamentoId = response.data.id;
    const mpStatus = response.data.status;
    const statusDetail = response.data.status_detail;
    console.log(`💳 MP cartao response: status=${mpStatus} status_detail=${statusDetail} id=${mpPagamentoId}`);

    // 7. Tratar resposta
    const duracao = plano.duracao_minutos || 60;

    if (mpStatus === "approved") {
      // Atomic: marca status=approved + liberado_em na mesma UPDATE, so executa
      // o corpo se for a PRIMEIRA vez (webhook concorrente pode ter chegado antes).
      const [marker] = await db.query(
        `UPDATE pagamentos
           SET status = 'approved', mp_pagamento_id = ?,
               expira_em = DATE_ADD(NOW(), INTERVAL ? MINUTE),
               liberado_em = NOW()
         WHERE id = ? AND liberado_em IS NULL`,
        [mpPagamentoId, duracao, pagId]
      );
      if (marker.affectedRows > 0) await registrarUsoCupom(pagId);

      let gateway = null;
      let username = null;
      let credLiberada = null; // { username, password } real gravado em radcheck
      if (marker.affectedRows > 0) {
        try {
          credLiberada = await liberarUsuario({
            mac, ip, plano: plano.nome, plano_id: plano.id, empresa_id: empresaId,
            // CPF do CLIENTE (lead), nao do titular do cartao. E o que vira username RADIUS.
            cpf: clienteCpf,
            cliente_id: cliente_id || null,
            portal_id: portalIdPagto,
            telefone: telefonePagto,
            contexto_tipo: "pagamento_cartao",
            empilharTempo: true, // so com marcador pagamentos.liberado_em (1 liberacao por pagamento)
            referencia_id: pagId,
          });
        } catch (liberarErr) {
          console.error("Erro ao liberar usuario apos cartao approved:", liberarErr.message);
          // Reverter marker pra webhook/polling poder retry
          await db.query(
            "UPDATE pagamentos SET liberado_em = NULL, observacao = ? WHERE id = ?",
            [`Erro ao liberar: ${liberarErr.message}`.slice(0, 250), pagId]
          );
        }
      }
      try {
        const [mkResult] = await db.query(
          "SELECT m.end_hotspot, m.ip FROM mikrotiks m WHERE m.id = ? LIMIT 1",
          [plano.mikrotik_id]
        );
        gateway = mkResult[0]?.end_hotspot || mkResult[0]?.ip || null;
        username = await resolverUsername(empresaId, clienteCpf || mac);
      } catch (e) {
        console.warn("Falha ao buscar gateway apos cartao approved:", e.message);
      }

      const finalUsername = credLiberada?.username || username || mac;
      // Senha REAL do radcheck (aleatoria). Se outro caminho (webhook) liberou antes,
      // le do banco; ultimo recurso = username (usuarios legados senha==username).
      // Username por MAC (sem CPF) com sessao aberta: nunca devolve a senha existente (ver liberarUsuario).
      const jaConectadoCartao = credLiberada
        ? !!credLiberada.ja_conectado
        : await macJaConectado({ cpf: clienteCpf, username: finalUsername });
      let senhaCartao = credLiberada?.password || null;
      if (!senhaCartao && !jaConectadoCartao) {
        try { senhaCartao = await obterSenhaRadius(finalUsername); } catch (e) { /* cai no fallback */ }
      }
      // Branch por vendor: Omada/UniFi precisam de gateway_info pro passo final
      // (browserauth / redirect); MikroTik segue o fluxo legado.
      const gatewayInfo = await montarGatewayInfo({
        mikrotik_id: plano.mikrotik_id, empresa_id: empresaId, mac, username: finalUsername,
      });
      return res.json({
        status: "approved",
        gateway,
        username: finalUsername,
        ...(jaConectadoCartao ? { ja_conectado: true } : { password: senhaCartao || finalUsername }),
        mp_pagamento_id: mpPagamentoId,
        gateway_info: gatewayInfo,
        // Acesso pago ja aberto em OUTRO aparelho: o portal oferece "desconectar a anterior e conectar aqui"
        ...(await tratarSessaoAtiva({ username: finalUsername, mac, empresaId, manterMesmoAparelho: true })),
      });
    }

    if (mpStatus === "rejected") {
      const mensagem = MP_ERROR_MESSAGES[statusDetail] || MP_ERROR_FALLBACK;
      await db.query(
        "UPDATE pagamentos SET status = 'rejected', mp_pagamento_id = ?, observacao = ? WHERE id = ?",
        [mpPagamentoId, statusDetail || "rejected", pagId]
      );
      return res.status(400).json({
        status: "rejected",
        message: mensagem,
        status_detail: statusDetail,
      });
    }

    // in_process / pending - frontend faz polling em /api/pagamentos/status
    await db.query(
      "UPDATE pagamentos SET mp_pagamento_id = ? WHERE id = ?",
      [mpPagamentoId, pagId]
    );
    return res.json({
      status: "pending",
      mp_pagamento_id: mpPagamentoId,
      message: "Pagamento em processamento. Aguarde...",
    });
  } catch (error) {
    const mpError = error.response?.data;
    console.error("💳 [ERRO] gerar pagamento cartao:");
    console.error("   message:", error.message);
    console.error("   http_status:", error.response?.status || "n/a");
    console.error("   mp_response:", mpError ? JSON.stringify(mpError).slice(0, 600) : "n/a");

    if (pagId) {
      await db.query("UPDATE pagamentos SET status = 'rejected', observacao = ? WHERE id = ?",
        [(mpError?.message || error.message).slice(0, 250), pagId]).catch(() => {});
    }

    if (mpError?.cause?.[0]?.description) {
      return res.status(400).json({ message: mpError.cause[0].description });
    }
    if (mpError?.message) {
      return res.status(400).json({ message: mpError.message });
    }
    return res.status(500).json({ message: "Erro ao processar pagamento com cartao." });
  }
};

exports.notificacaoWebhook = async (req, res) => {
  // Log de entrada bruto - dispara ANTES de qualquer validacao pra
  // confirmar que o webhook esta realmente chegando ao servidor.
  console.log("[webhook MP] recebido:", {
    headers_sig: req.headers["x-signature"]?.slice(0, 60),
    headers_req_id: req.headers["x-request-id"],
    body_topic: req.body?.topic || req.body?.type,
    body_data_id: req.body?.data?.id,
    body_action: req.body?.action,
  });
  try {
    const topic = req.body.topic || req.body.type;
    if (topic !== "payment") {
      console.log("[webhook MP] topic !== payment, ignorando:", topic);
      return res.sendStatus(200);
    }

    const mpPagamentoId = req.body.data?.id;
    if (!mpPagamentoId) {
      console.log("[webhook MP] sem data.id, retornando 400");
      return res.sendStatus(400);
    }
    // id vai direto na URL da API do MP: so numerico (senao ignora, 200 para nao reenviar)
    if (!/^\d{1,20}$/.test(String(mpPagamentoId))) {
      console.warn("[webhook MP] data.id nao numerico, ignorando");
      return res.sendStatus(200);
    }

    // Tentar descobrir a empresa pelo pagamento existente.
    // Tambem guardamos o status ANTERIOR pra detectar webhook duplicado:
    // se o pagamento ja estava 'approved' antes deste webhook chegar, entao
    // ja foi processado (pelo direct response do /gerar-cartao ou webhook previo)
    // e NAO devemos chamar liberarUsuario de novo (senao dispara WhatsApp dobrado).
    const [existente] = await db.query(
      "SELECT id, empresa_id, status, valor FROM pagamentos WHERE mp_pagamento_id = ?",
      [mpPagamentoId]
    );

    let empresaId = existente[0]?.empresa_id || null;
    const statusAnterior = existente[0]?.status || null;

    // Validacao opcional da assinatura x-signature do webhook MP.
    // Se a empresa tiver `webhook_secret` em empresa_configs.config_json.mercadopago,
    // valida HMAC-SHA256; senao, pula (modo compat). Se a empresa ainda nao foi
    // descoberta (primeira chamada do webhook antes do match por external_reference),
    // tambem pula - validacao acontece apenas quando ja conseguimos identificar a empresa.
    if (empresaId) {
      const cfgSig = await getMpConfig(empresaId);
      const secret = cfgSig?.webhook_secret || null;
      if (!validarAssinaturaWebhook(req.headers, mpPagamentoId, secret)) {
        console.warn(`[webhook MP] 401 assinatura invalida (mp_id=${mpPagamentoId} empresa=${empresaId}). Verifique webhook_secret em empresa_configs.`);
        return res.sendStatus(401);
      }
    }

    // Buscar token de acesso
    let accessToken;
    if (empresaId) {
      const [[empresaConfig]] = await db.query(
        "SELECT config_json FROM empresa_configs WHERE empresa_id = ? AND config_type = 'mercadopago'",
        [empresaId]
      );
      if (empresaConfig) {
        const cfg = typeof empresaConfig.config_json === 'string'
          ? JSON.parse(empresaConfig.config_json)
          : empresaConfig.config_json;
        accessToken = cfg.access_token;
      }
    }

    // Fallback para config legada
    if (!accessToken) {
      const config = await getConfig(empresaId);
      accessToken = config?.access_token;
    }

    if (!accessToken) {
      console.warn(`[webhook MP] 401 sem access_token (mp_id=${mpPagamentoId} empresa=${empresaId || 'desconhecida'}). Tipico do webhook de TESTE do painel MP (data.id=123456 nao existe no banco) ou empresa sem config MP cadastrada.`);
      return res.sendStatus(401);
    }

    const response = await axios.get(
      `https://api.mercadopago.com/v1/payments/${mpPagamentoId}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const pagamento = response.data;

    // O corpo do webhook nao e confiavel; a fonte da verdade e o pagamento buscado no MP. Mesmo assim,
    // o pagamento do MP tem que ser o MESMO registro interno (referencia e valor), senao um pagamento
    // real e barato de outra empresa/plano aprovaria um pagamento caro ainda em aberto.
    const ESTORNO_MP = ["refunded", "charged_back"];
    if (existente.length > 0 && (pagamento.status === "approved" || ESTORNO_MP.includes(pagamento.status))) {
      const ref = String(pagamento.external_reference || "").match(/^pag_(\d+)_emp_(\d+)$/);
      if (ref && (Number(ref[1]) !== Number(existente[0].id) || Number(ref[2]) !== Number(existente[0].empresa_id))) {
        console.warn(`[webhook MP] external_reference nao confere (mp_id=${mpPagamentoId}): nao aprova`);
        return res.sendStatus(200);
      }
      const esperado = Number(existente[0].valor) / 100; // pagamentos.valor guarda CENTAVOS; o MP devolve reais
      const pago = Number(pagamento.transaction_amount);
      if (Number.isFinite(esperado) && esperado > 0 && Number.isFinite(pago) && Math.abs(esperado - pago) > 0.01) {
        console.warn(`[webhook MP] valor pago (${pago}) diferente do esperado (${esperado}) (mp_id=${mpPagamentoId}): nao aprova`);
        return res.sendStatus(200);
      }
    }

    // Extrair empresa_id da external_reference se não temos ainda
    if (!empresaId && pagamento.external_reference) {
      const match = pagamento.external_reference.match(/empresa_(\d+)|emp_(\d+)/);
      if (match) empresaId = parseInt(match[1] || match[2], 10);
    }

    // Checkout Pro: external_reference no formato "pag_X_emp_Y" - lookup por id interno
    // pra encontrar a row pre-criada com mp_pagamento_id=preference_id e atualizar pra
    // o payment_id real.
    if (existente.length === 0 && pagamento.external_reference) {
      const pagMatch = pagamento.external_reference.match(/^pag_(\d+)_emp_(\d+)$/);
      if (pagMatch) {
        const internalId = parseInt(pagMatch[1], 10);
        const [byInternal] = await db.query(
          "SELECT id, empresa_id, valor, mp_pagamento_id FROM pagamentos WHERE id = ?",
          [internalId]
        );
        const linha = byInternal[0];
        // Mesmas checagens do caminho normal + so adota linha ainda sem pagamento MP (ou o mesmo):
        // senao um pagamento real e barato (ou de outra empresa) aprovaria uma linha cara em aberto.
        let adotavel = !!linha;
        if (linha) {
          if (Number(pagMatch[2]) !== Number(linha.empresa_id)) adotavel = false;
          if (linha.mp_pagamento_id != null && String(linha.mp_pagamento_id) !== String(mpPagamentoId)) adotavel = false;
          const esperado = Number(linha.valor) / 100; // centavos -> reais
          const pago = Number(pagamento.transaction_amount);
          if (Number.isFinite(esperado) && esperado > 0 && Number.isFinite(pago) && Math.abs(esperado - pago) > 0.01) adotavel = false;
          // Empresa que ja foi descoberta por outro caminho tem que ser a mesma da linha
          if (empresaId && Number(empresaId) !== Number(linha.empresa_id)) adotavel = false;
        }
        if (linha && !adotavel) {
          console.warn(`[webhook MP] linha pag_${internalId} nao confere (empresa/valor/mp_id) (mp_id=${mpPagamentoId}): nao adota`);
          return res.sendStatus(200);
        }
        if (linha) {
          existente.push({ id: linha.id, empresa_id: linha.empresa_id });
          empresaId = empresaId || linha.empresa_id;
          await db.query(
            "UPDATE pagamentos SET mp_pagamento_id = ? WHERE id = ? AND (mp_pagamento_id IS NULL OR mp_pagamento_id = ?)",
            [mpPagamentoId, internalId, mpPagamentoId]
          );
          console.log(`webhook: matched pag_id=${internalId} via external_reference, mp_pagamento_id atualizado`);
        }
      }
    }

    // Estorno/chargeback de um pagamento nosso que estava aprovado: marca o status e remove o acesso so se o
    // cliente nao tem outro pagamento aprovado vigente. Idempotente (UPDATE so age em 'approved').
    if (ESTORNO_MP.includes(pagamento.status) && existente.length > 0) {
      try {
        const [m] = await db.query(
          "UPDATE pagamentos SET status = ? WHERE id = ? AND empresa_id = ? AND status = 'approved'",
          [pagamento.status, existente[0].id, existente[0].empresa_id]
        );
        if (m && m.affectedRows > 0) {
          console.warn(`[webhook MP] pagamento ${existente[0].id} ${pagamento.status} (empresa=${existente[0].empresa_id}): status atualizado`);
          const [[reg]] = await db.query(
            "SELECT id, mac, empresa_id, cpf FROM pagamentos WHERE id = ? AND empresa_id = ?",
            [existente[0].id, existente[0].empresa_id]
          );
          const removido = await removerAcessoSeSemOutroPagamento(reg);
          console.warn(`[webhook MP] estorno do pagamento ${existente[0].id}: acesso ${removido ? "removido" : "mantido (outro pagamento vigente ou sem MAC)"}`);
        }
      } catch (estornoErr) {
        console.error("[webhook MP] erro ao tratar estorno:", estornoErr.message);
      }
      return res.sendStatus(200);
    }

    if (pagamento.status === "approved") {
      const planoNome = pagamento.description;
      const valorPago = pagamento.transaction_amount;
      const email = pagamento.payer?.email || null;

      if (existente.length > 0) {
        // Buscar plano filtrando por empresa
        const planoQuery = empresaId
          ? "SELECT duracao_minutos FROM planos WHERE nome = ? AND empresa_id = ? LIMIT 1"
          : "SELECT duracao_minutos FROM planos WHERE nome = ? LIMIT 1";
        const planoParams = empresaId ? [planoNome, empresaId] : [planoNome];
        const [planoInfo] = await db.query(planoQuery, planoParams);
        const duracao = planoInfo[0]?.duracao_minutos || 60;

        // So aprova quem ainda nao foi aprovado/expirado: um webhook repetido (ou forjado) nao pode
        // renovar `expira_em` nem reativar um pagamento ja vencido (acesso gratis indefinido).
        await db.query(
          `UPDATE pagamentos SET status = 'approved', email = ?, expira_em = DATE_ADD(NOW(), INTERVAL ? MINUTE)
           WHERE mp_pagamento_id = ? AND status NOT IN ('approved', 'expirado')`,
          [email, duracao, mpPagamentoId]
        );

        // CPF de quem PAGOU (dado do banco no PIX): so ele pode confirmar o CPF do cadastro
        // (leadUtils.cpfConfirmado). Nunca bloqueia a liberacao; ausente = marcador DESCONHECIDO (nao confirma).
        try {
          const pagadorCpf = extrairCpfPagador(pagamento);
          // Sem dado do banco o pagamento NAO confirma o CPF (marcador); so legado NULL conta.
          await db.query(
            "UPDATE pagamentos SET pagador_cpf = ? WHERE mp_pagamento_id = ? AND pagador_cpf IS NULL",
            [pagadorCpf || PAGADOR_DESCONHECIDO, mpPagamentoId]
          );
          if (!pagadorCpf) {
            console.warn(`[webhook MP] PIX aprovado sem CPF do pagador (mp_id=${mpPagamentoId} empresa=${empresaId || "-"}): nao confirma o CPF`);
          } else {
            const [[reg]] = await db.query("SELECT cpf FROM pagamentos WHERE mp_pagamento_id = ? LIMIT 1", [mpPagamentoId]);
            if (reg?.cpf && !cpfCompativel(pagadorCpf, reg.cpf)) {
              console.warn(`[webhook MP] pagador diferente do CPF do cadastro (mp_id=${mpPagamentoId} empresa=${empresaId || "-"}): nao confirma o CPF`);
            }
          }
        } catch (pagErr) {
          console.warn("[webhook MP] nao gravou pagador_cpf:", pagErr.message);
        }
      } else {
        const planoQuery = empresaId
          ? "SELECT id, duracao_minutos FROM planos WHERE nome = ? AND empresa_id = ? LIMIT 1"
          : "SELECT id, duracao_minutos FROM planos WHERE nome = ? LIMIT 1";
        const planoParams = empresaId ? [planoNome, empresaId] : [planoNome];
        const [planos] = await db.query(planoQuery, planoParams);
        const planoId = planos[0]?.id || null;
        const duracao = planos[0]?.duracao_minutos || 60;

        await db.query(`
          INSERT INTO pagamentos (empresa_id, plano_id, email, nome_plano, valor, status, mp_pagamento_id, expira_em)
          VALUES (?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))
        `, [empresaId, planoId, email, planoNome, Math.round(Number(valorPago) * 100), pagamento.status, mpPagamentoId, duracao]); // pagamentos.valor = CENTAVOS (o MP devolve reais)
      }

      const [info] = await db.query(
        "SELECT id, mac, IP as ip, nome_plano, plano_id, empresa_id, cpf, cliente_id, portal_id, telefone FROM pagamentos WHERE mp_pagamento_id = ?",
        [mpPagamentoId]
      );
      const {
        id: pagIdWebhook,
        mac, ip, nome_plano, plano_id: pagPlanoId,
        empresa_id: pagEmpresaId,
        cpf: pagCpf,
        cliente_id: pagClienteId,
        portal_id: pagPortalId,
        telefone: pagTelefone,
      } = info[0] || {};

      // Idempotencia atomica via liberado_em (unificada entre webhook, polling,
      // direct response do cartao). Se affectedRows > 0, esta request e' a
      // primeira a liberar este pagamento. Se = 0, outro caminho ja liberou.
      let marcado = false;
      if (mac && nome_plano) {
        const [m] = await db.query(
          "UPDATE pagamentos SET liberado_em = NOW() WHERE id = ? AND status = 'approved' AND liberado_em IS NULL",
          [pagIdWebhook]
        );
        marcado = m.affectedRows > 0;
        if (marcado) await registrarUsoCupom(pagIdWebhook);
      }

      if (marcado) {
        try {
          await liberarUsuario({
            mac,
            ip,
            plano: nome_plano,
            plano_id: pagPlanoId || null,
            empresa_id: pagEmpresaId || empresaId,
            cpf: pagCpf || null,
            cliente_id: pagClienteId || null,
            portal_id: pagPortalId || null,
            telefone: pagTelefone || null,
            contexto_tipo: "pagamento_pix",
            empilharTempo: true, // so com marcador pagamentos.liberado_em (1 liberacao por pagamento)
            referencia_id: pagIdWebhook,
          });
        } catch (liberarErr) {
          console.error("Erro ao liberar usuario após pagamento aprovado:", liberarErr.message);
          // Reverter marker pra permitir retry em webhook/polling seguinte
          await db.query(
            "UPDATE pagamentos SET liberado_em = NULL, observacao = ? WHERE id = ?",
            [`Erro ao liberar: ${liberarErr.message}`, pagIdWebhook]
          );
        }
      } else if (mac && nome_plano) {
        console.log(`webhook: pagamento ${pagIdWebhook} ja foi liberado antes, pulando (idempotencia)`);
      }
    }

    res.sendStatus(200);
  } catch (error) {
    console.error("Erro no webhook:", error.response?.data || error.message);
    res.sendStatus(500);
  }
};

// Limite/pagina das listas do painel: sem `limit` devolve as 500 mais recentes; `limit` vale ate 200 e `page` (1+)
// pagina. Continua devolvendo um ARRAY (formato que a tela Pagamentos espera).
function limitePagina(query) {
  const temLimit = query && query.limit !== undefined && query.limit !== "";
  let limit = 500;
  if (temLimit) {
    limit = parseInt(query.limit, 10);
    if (!Number.isInteger(limit) || limit < 1) limit = 50;
    limit = Math.min(limit, 200);
  }
  let page = parseInt(query && query.page, 10);
  if (!Number.isInteger(page) || page < 1) page = 1;
  return { limit, offset: (page - 1) * limit };
}

exports.listarPagamentosAprovados = async (req, res) => {
  try {
    const { limit, offset } = limitePagina(req.query);
    const [rows] = await db.query(`
      SELECT id, plano_id, nome_plano, email, valor, status, criado_em, mp_pagamento_id
      FROM pagamentos
      WHERE status = 'approved' AND empresa_id = ?
      ORDER BY criado_em DESC, id DESC
      LIMIT ? OFFSET ?
    `, [req.empresa_id, limit, offset]);
    res.json(rows);
  } catch (error) {
    console.error("Erro ao buscar pagamentos:", error);
    res.status(500).json({ message: "Erro ao buscar pagamentos." });
  }
};

exports.listarTodosPagamentos = async (req, res) => {
  try {
    const { limit, offset } = limitePagina(req.query);
    const [rows] = await db.query(`
      SELECT id, plano_id, nome_plano, email, valor, status, criado_em, mac, ip, mp_pagamento_id
      FROM pagamentos
      WHERE empresa_id = ?
      ORDER BY criado_em DESC, id DESC
      LIMIT ? OFFSET ?
    `, [req.empresa_id, limit, offset]);
    res.json(rows);
  } catch (error) {
    console.error("Erro ao buscar pagamentos:", error);
    res.status(500).json({ message: "Erro ao buscar pagamentos." });
  }
};

// Botao "Sincronizar" da tela Pagamentos: confere no gateway (Asaas/Efi) os PIX que ficaram "aguardando" (webhook
// perdido ou pausado) e aprova/libera os que ja foram pagos. A fonte da verdade e' o gateway (a mesma confirmacao do
// webhook e do polling, idempotente); nunca aprova por conta propria. Mercado Pago confirma so pelo webhook/portal.
exports.sincronizarPagamentos = async (req, res) => {
  try {
    const id = req.params.id ? Number(req.params.id) : null;
    if (req.params.id && !Number.isInteger(id)) return res.status(400).json({ message: "Pagamento inválido." });
    const [rows] = await db.query(
      `SELECT id, gateway FROM pagamentos
        WHERE empresa_id = ? AND status = 'aguardando' AND gateway IN ('asaas','efi') AND mp_pagamento_id IS NOT NULL
          ${id ? "AND id = ?" : "AND criado_em > DATE_SUB(NOW(), INTERVAL 7 DAY)"}
        ORDER BY id DESC LIMIT 50`,
      id ? [req.empresa_id, id] : [req.empresa_id]
    );
    let aprovados = 0, pendentes = 0, erros = 0;
    for (const p of rows) {
      try {
        const r = p.gateway === "efi" ? await confirmarPagamentoEfi(p.id) : await confirmarPagamentoAsaas(p.id);
        if (r === "approved") aprovados += 1; else pendentes += 1;
      } catch (err) {
        erros += 1;
        console.warn("[sincronizar] pagamento", p.id, err.message);
      }
    }
    res.json({ conferidos: rows.length, aprovados, pendentes, erros });
  } catch (err) {
    console.error("Erro ao sincronizar pagamentos:", err.message);
    res.status(500).json({ message: "Erro ao sincronizar pagamentos." });
  }
};

exports.liberarManual = async (req, res) => {
  try {
    const { id } = req.params;

    const [pagamento] = await db.query(
      "SELECT id, mac, IP as ip, nome_plano, plano_id, cpf, cliente_id, portal_id, telefone, status, liberado_em FROM pagamentos WHERE id = ? AND empresa_id = ?",
      [id, req.empresa_id]
    );

    if (!pagamento.length) {
      return res.status(404).json({ message: "Pagamento não encontrado." });
    }

    // So libera pagamento ainda pendente e nunca liberado: aprovado/expirado/rejeitado ou ja com
    // liberado_em nao pode ser reaberto (renovaria acesso e regravaria a senha de outro cliente).
    const st = String(pagamento[0].status || "").toLowerCase();
    if (!["aguardando", "pending", "in_process"].includes(st) || pagamento[0].liberado_em) {
      return res.status(409).json({ message: "Este pagamento não está pendente de liberação." });
    }

    const { mac, ip, nome_plano, plano_id, cpf: pagCpf, cliente_id: pagClienteId, portal_id: pagPortalId, telefone: pagTelefone } = pagamento[0];

    const [planoInfo] = await db.query(
      "SELECT duracao_minutos FROM planos WHERE id = ? AND empresa_id = ?",
      [plano_id, req.empresa_id]
    );
    const duracao = planoInfo[0]?.duracao_minutos || 60;

    await liberarUsuario({
      mac, ip, plano: nome_plano, plano_id, empresa_id: req.empresa_id, cpf: pagCpf || null,
      cliente_id: pagClienteId || null,
      portal_id: pagPortalId || null,
      telefone: pagTelefone || null,
      contexto_tipo: "liberacao_manual",
      referencia_id: parseInt(id, 10),
    });

    await db.query(
      "UPDATE pagamentos SET status = 'approved', expira_em = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ? AND empresa_id = ?",
      [duracao, id, req.empresa_id]
    );

    res.json({ message: "Usuário liberado manualmente." });
  } catch (error) {
    console.error("Erro ao liberar manualmente:", error.message);
    res.status(500).json({ message: "Erro ao liberar manualmente." });
  }
};

exports.verificarStatusPagamento = async (req, res) => {
  try {
    const { mac, ip, pagamento_id } = req.query;

    // Proof-of-possession: exige pagamento_id + mac do MESMO registro. Sem
    // isso o endpoint publico era enumeravel por MAC/IP global e vazava
    // credenciais de pagamentos de qualquer empresa. O escopo de empresa e'
    // o proprio registro (empresa_id do pagamento casado).
    if (!pagamento_id || !mac) {
      return res.status(400).json({ status: "parametros_invalidos" });
    }

    const [pagamento] = await db.query(
      "SELECT id, status, nome_plano, plano_id, empresa_id, cpf, cliente_id, portal_id, telefone FROM pagamentos WHERE mp_pagamento_id = ? AND LOWER(mac) = LOWER(?) LIMIT 1",
      [pagamento_id, mac]
    );

    if (!pagamento.length) {
      return res.status(404).json({ status: "nao_encontrado" });
    }

    // Asaas: se o webhook se perder, confirma direto na API (a fonte da verdade) e recarrega o status.
    if (pagamento[0].status === "aguardando") {
      try {
        const [[gw]] = await db.query("SELECT gateway FROM pagamentos WHERE id = ?", [pagamento[0].id]);
        if (gw?.gateway === "asaas" || gw?.gateway === "efi") {
          if (gw.gateway === "efi") await confirmarPagamentoEfi(pagamento[0].id);
          else await confirmarPagamentoAsaas(pagamento[0].id);
          const [[atual]] = await db.query("SELECT status FROM pagamentos WHERE id = ?", [pagamento[0].id]);
          if (atual) pagamento[0].status = atual.status;
        }
      } catch (err) {
        // sem coluna gateway (migration 067 pendente) ou Asaas fora do ar: segue com o status gravado
        console.warn("[status] confirmacao Asaas indisponivel:", err.message);
      }
    }

    const {
      id: pagIdStatus,
      status, nome_plano, plano_id: pagPlanoIdStatus,
      empresa_id: pagEmpresaId,
      cpf: pagCpf,
      cliente_id: pagClienteId,
      portal_id: pagPortalId,
      telefone: pagTelefone,
    } = pagamento[0];

    // Buscar MikroTik filtrando por empresa
    const mkQuery = pagEmpresaId
      ? `SELECT m.id AS mikrotik_id, m.end_hotspot, m.ip FROM mikrotiks m JOIN planos p ON p.mikrotik_id = m.id WHERE p.nome = ? AND p.empresa_id = ? LIMIT 1`
      : `SELECT m.id AS mikrotik_id, m.end_hotspot, m.ip FROM mikrotiks m JOIN planos p ON p.mikrotik_id = m.id WHERE p.nome = ? LIMIT 1`;
    const mkParams = pagEmpresaId ? [nome_plano, pagEmpresaId] : [nome_plano];
    const [mikrotikResult] = await db.query(mkQuery, mkParams);

    const mikrotik = mikrotikResult[0];
    const gateway = mikrotik?.end_hotspot || mikrotik?.ip || null;

    let senhaLiberada = null; // senha real (radcheck) quando ESTA request liberou
    let jaConectadoStatus = false; // username por MAC com sessao aberta: nunca devolve a senha existente
    if (status === "approved") {
      // Idempotencia atomica: tenta marcar 'liberado_em' se ainda nao foi liberado.
      // Se affectedRows > 0 -> este e' o primeiro request que vai liberar, segue.
      // Se = 0 -> outro request ja liberou (ex: webhook anterior, outro polling) -> skip.
      // ESSA logica substitui a checagem "radcheck existe?" antiga, que era BUG:
      // se o cliente ja tinha radcheck de pagamento anterior esgotado, o sistema
      // pulava liberarUsuario e deixava credenciais velhas (sem saldo) -> MikroTik
      // rejeitava o login e cliente caia de volta no captive portal.
      const [marker] = await db.query(
        "UPDATE pagamentos SET liberado_em = NOW() WHERE id = ? AND status = 'approved' AND liberado_em IS NULL",
        [pagIdStatus]
      );
      if (marker.affectedRows > 0) await registrarUsoCupom(pagIdStatus);
      if (marker.affectedRows > 0) {
        try {
          const cred = await liberarUsuario({
            mac, ip, plano: nome_plano, plano_id: pagPlanoIdStatus || null, empresa_id: pagEmpresaId, cpf: pagCpf || null,
            cliente_id: pagClienteId || null,
            portal_id: pagPortalId || null,
            telefone: pagTelefone || null,
            contexto_tipo: "pagamento_pix",
            empilharTempo: true, // so com marcador pagamentos.liberado_em (1 liberacao por pagamento)
            referencia_id: pagIdStatus,
          });
          if (cred?.password) senhaLiberada = cred.password;
          if (cred?.ja_conectado) jaConectadoStatus = true;
        } catch (liberarErr) {
          console.error("Erro ao liberar usuario no status check:", liberarErr.message);
          // Reverter marker pra permitir retry numa proxima chamada
          await db.query("UPDATE pagamentos SET liberado_em = NULL WHERE id = ?", [pagIdStatus]);
        }
      }
    }

    const cpfLimpoResp = pagCpf ? pagCpf.replace(/\D/g, "") : null;
    // Username REAL do RADIUS (o mesmo que liberarUsuario grava): separado por empresa
    const usernameResp = await resolverUsername(pagEmpresaId, cpfLimpoResp || mac);

    // GUARD: se status=approved mas radcheck ainda nao existe no RADIUS, e'
    // porque outra request concorrente (webhook ou polling anterior) ainda
    // esta rodando liberarUsuario. Retornar 'approved' aqui mandaria o
    // frontend redirecionar pro MikroTik antes do FreeRADIUS ter as
    // credenciais, e o cliente cairia de volta no captive portal. Melhor
    // "fingir" pending - o proximo polling tentara de novo e radcheck ja
    // estara la.
    let senhaResp = null;
    if (status === "approved") {
      // Senha vem do radcheck (aleatoria). Com pagamentoId, so vale se a liberacao
      // deste pagamento ja terminou (evita devolver senha de ciclo anterior
      // enquanto outra request ainda regrava as credenciais).
      if (!senhaLiberada && !jaConectadoStatus) {
        jaConectadoStatus = await macJaConectado({ cpf: cpfLimpoResp, username: usernameResp });
      }
      if (!jaConectadoStatus) {
        senhaResp = senhaLiberada || await obterSenhaRadius(usernameResp, { pagamentoId: pagIdStatus });
      }
      if (!senhaResp && !jaConectadoStatus) {
        return res.json({
          status: "pending",
          gateway: null,
          username: null,
          liberando: true, // flag opcional pro frontend mostrar "liberando..."
        });
      }
    }

    // Resposta publica NAO retorna cpf. Retorna `password` (agora ALEATORIA, lida do
    // radcheck, nao mais == username/CPF) so quando approved: o redirect de auto-login
    // precisa dela. Protegido pela prova de posse (mp_pagamento_id + mac do MESMO registro).
    // gateway_info: branch por vendor (Omada browserauth / UniFi redirect).
    const gatewayInfoStatus = status === "approved"
      ? await montarGatewayInfo({
          mikrotik_id: mikrotik?.mikrotik_id, empresa_id: pagEmpresaId, mac, username: usernameResp,
        })
      : null;
    // `username` (contem o CPF) so sai depois de aprovado: o cliente_id e' sequencial e /gerar aceita o de
    // outro cliente, entao antes da aprovacao qualquer um colheria CPFs olhando o status do proprio PIX.
    res.json({
      status, gateway,
      ...(status === "approved" ? { username: usernameResp } : { username: null }),
      ...(status === "approved" && senhaResp ? { password: senhaResp } : {}),
      ...(status === "approved" && jaConectadoStatus ? { ja_conectado: true } : {}),
      gateway_info: gatewayInfoStatus,
      // Acesso pago ja aberto em OUTRO aparelho: o portal oferece "desconectar a anterior e conectar aqui"
      ...(status === "approved" && senhaResp
        ? await tratarSessaoAtiva({ username: usernameResp, mac, empresaId: pagEmpresaId, manterMesmoAparelho: true })
        : {}),
    });
  } catch (error) {
    console.error("Erro ao verificar status:", error.message);
    res.status(500).json({ message: "Erro interno ao verificar status." });
  }
};

// ============================================================================
// PIX TRIAL - Acesso free de N minutos ao clicar em "copiar PIX"
// ============================================================================
// Logica:
//   1. Portal tem que ter pix_trial_enabled=true em configuracoes (JSON)
//   2. CPF obrigatorio (vem do lead via cliente_id OU do proprio pagamento)
//   3. Rate limit: 1 trial por CPF a cada 24h
//   4. Excecao do rate limit: se o ultimo trial deu em pagamento approved,
//      usuario pode gerar novo trial (cliente legitimo). Se NAO pagou, bloqueia.
//   5. Marca pagamentos.trial_liberado_em = NOW() pra rastrear
//   6. Cria usuario RADIUS temporario via gerarAcessoTemporario

exports.liberarPixTrial = async (req, res) => {
  try {
    // Prova de posse (como o /status): o id interno e' sequencial, entao so ele nao basta — sem
    // mp_pagamento_id + mac do MESMO registro qualquer um trocaria a senha do CPF de outro pagamento.
    const { pagamento_id, mp_pagamento_id, mac: macReq } = req.body || {};
    if (!pagamento_id || !mp_pagamento_id || !macReq) {
      return res.status(400).json({ message: "pagamento_id, mp_pagamento_id e mac obrigatorios" });
    }
    if (!normalizarMac(macReq)) return res.status(400).json({ message: "MAC inválido" });

    // Buscar pagamento com dados do plano e portal
    const [[pag]] = await db.query(
      `SELECT p.id, p.mac, p.IP as ip, p.cpf, p.cliente_id, p.portal_id, p.plano_id,
              p.empresa_id, p.status, p.trial_liberado_em,
              pl.mikrotik_id, pl.nome as plano_nome,
              po.configuracoes as portal_config
         FROM pagamentos p
         LEFT JOIN planos pl ON pl.id = p.plano_id
         LEFT JOIN portais po ON po.id = p.portal_id AND po.empresa_id = p.empresa_id
        WHERE p.id = ? AND p.mp_pagamento_id = ? AND LOWER(p.mac) = LOWER(?) LIMIT 1`,
      [pagamento_id, String(mp_pagamento_id), String(macReq)]
    );

    if (!pag) return res.status(404).json({ message: "Pagamento nao encontrado" });

    // 0. Uma vez por pagamento (e so enquanto ele esta em aberto): quem ja recebeu o acesso gratis deste
    //    PIX nao tem as credenciais regravadas (trocaria a senha de quem esta conectado), e pagamento
    //    ja aprovado/expirado nao precisa de trial. O front trata 409 como "ja liberado".
    if (pag.trial_liberado_em) {
      return res.status(409).json({ ja_liberado: true, message: "Acesso gratis ja utilizado neste pagamento" });
    }
    if (pag.status === "approved" || pag.status === "expirado") {
      return res.status(409).json({ message: "Pagamento ja finalizado" });
    }

    // 1. Verificar se portal tem o trial habilitado
    let portalCfg = {};
    try {
      if (pag.portal_config) {
        portalCfg = typeof pag.portal_config === "string"
          ? JSON.parse(pag.portal_config)
          : pag.portal_config;
      }
    } catch (e) { /* JSON invalido -> config vazia */ }

    if (!portalCfg.pix_trial_enabled) {
      return res.status(403).json({ message: "Trial desativado neste portal" });
    }

    const duracaoMin = parseInt(portalCfg.pix_trial_duracao_minutos || 5, 10);
    const duracaoSeg = duracaoMin * 60;

    // 2. Resolver CPF: direto do pagamento ou via cliente_id -> lead
    let cpfCliente = pag.cpf ? String(pag.cpf).replace(/\D/g, "") : null;
    if (!cpfCliente && pag.cliente_id) {
      const [[lead]] = await db.query(
        "SELECT cpf FROM leads WHERE id = ? LIMIT 1",
        [pag.cliente_id]
      );
      cpfCliente = lead?.cpf ? String(lead.cpf).replace(/\D/g, "") : null;
    }

    if (!cpfCliente) {
      return res.status(400).json({ message: "CPF obrigatorio para liberar acesso free" });
    }

    // 3. Rate limit 24h (comportamento do portal de pagamento):
    //    - cada passada pelo portal pode ganhar um trial novo, ate MAX_TRIALS
    //      nao-pagos por CPF na janela de 24h; a partir dai bloqueia (tem que pagar)
    //    - trials cujo pagamento foi approved NAO contam (cliente legitimo)
    const MAX_TRIALS_24H = 2;
    const [trials] = await db.query(
      `SELECT id, status, trial_liberado_em
         FROM pagamentos
        WHERE empresa_id = ?
          AND REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','') = ?
          AND trial_liberado_em IS NOT NULL
          AND trial_liberado_em > DATE_SUB(NOW(), INTERVAL 24 HOUR)
          AND status <> 'approved'
        ORDER BY trial_liberado_em DESC`,
      [pag.empresa_id, cpfCliente]
    );

    if (trials.length >= MAX_TRIALS_24H) {
      const maisAntigo = trials[trials.length - 1];
      const proximoPermitido = new Date(
        new Date(maisAntigo.trial_liberado_em).getTime() + 24 * 60 * 60 * 1000
      );
      return res.status(429).json({
        message: "Voce ja usou o acesso free 2 vezes. Realize o pagamento para continuar navegando.",
        retry_after: proximoPermitido.toISOString(),
      });
    }

    // 3.05 Teto por IP (req.ip) do estabelecimento/portal: contorna quem troca MAC e CPF para
    //      ganhar acesso gratis em serie. Registrado so quando o trial e' de fato liberado (abaixo).
    const chaveTrialIp = trialIpChave(req, pag);
    if (trialIpRecentes(chaveTrialIp).length >= tetoTrialPorIp()) {
      return res.status(429).json({ ok: false, limite_local: true, message: MSG_LIMITE_LOCAL });
    }

    // 3.1 Acesso do CPF ja aberto em OUTRO aparelho: gerarAcessoTemporario regravaria as credenciais
    //     do acesso que esta no ar e o login daqui seria recusado (Simultaneous-Use=1). Antes de tocar
    //     no RADIUS, devolve o aviso; o cliente decide e o front repete o pedido depois de desconectar.
    //     Nada e' gravado (nem trial_liberado_em), entao nao consome o limite de trials.
    // Username REAL do RADIUS: separado por empresa (o mesmo que liberarUsuario usa na aprovacao)
    const usernameTrial = await resolverUsername(pag.empresa_id, cpfCliente);

    // 3.0 O trial REGRAVA o acesso do CPF (gerarAcessoTemporario apaga radcheck/radreply/radusergroup):
    //     quem ja tem saldo ativo perderia o tempo pago ao gerar um PIX para renovar, e o mesmo caminho
    //     serviria para apagar o saldo de um CPF alheio. Com saldo nao se grava NADA (nem
    //     trial_liberado_em, entao nao gasta o limite de trials) e nao se devolve credencial: o cliente
    //     segue com o acesso que ja tem e o PIX continua valido. Erro de banco = nao libera o trial.
    let saldoTrial;
    try {
      saldoTrial = await verificarSaldoRadius(usernameTrial);
    } catch (errSaldo) {
      console.error("[pix-trial] nao foi possivel conferir o saldo:", errSaldo.message);
      return res.status(503).json({ message: "Nao foi possivel liberar o acesso free agora" });
    }
    if (saldoTrial.existe && saldoTrial.temSaldo) {
      return res.json({ ok: false, ja_tem_acesso: true });
    }
    // Mesmo criterio da geracao do PIX (defesa extra: sem saldo ele devolve false; erro = recusa)
    try {
      if (await bloqueiaPagamentoAlheio({ cpf: cpfCliente, mac: pag.mac, empresaId: pag.empresa_id })) {
        return res.json({ ok: false, ja_tem_acesso: true });
      }
    } catch (errAlheio) {
      console.error("[pix-trial] bloqueiaPagamentoAlheio:", errAlheio.message);
      return res.status(503).json({ message: "Nao foi possivel liberar o acesso free agora" });
    }
    const sessaoAberta = await tratarSessaoAtiva({
      username: usernameTrial, mac: pag.mac, empresaId: pag.empresa_id, manterMesmoAparelho: true,
    });
    if (sessaoAberta.requer_desconexao) {
      return res.json({ ok: false, username: usernameTrial, ...sessaoAberta });
    }

    // 4. Criar usuario RADIUS ja com o CPF (usuario definitivo). Assim, quando o
    //    pagamento for aprovado, liberarUsuario faz upgrade da sessao ativa via CoA
    //    (sem reconexao) em vez de criar um usuario pixfree_ separado (1.7).
    const { username, password, gateway } = await gerarAcessoTemporario(
      pag.mac,
      pag.ip,
      pag.plano_id,
      pag.empresa_id,
      {
        username: usernameTrial,
        duracaoSegundos: duracaoSeg,
        rateLimit: "2M/2M",
      }
    );

    // 5. Marca no pagamento que o trial foi liberado
    await db.query(
      "UPDATE pagamentos SET trial_liberado_em = NOW() WHERE id = ?",
      [pag.id]
    );
    trialIpRegistrar(chaveTrialIp);

    const gatewayInfoTrial = await montarGatewayInfo({
      mikrotik_id: pag.mikrotik_id, empresa_id: pag.empresa_id, mac: pag.mac,
      username, duracaoSegundos: duracaoSeg,
    });

    res.json({
      ok: true,
      username,
      password,
      gateway,
      duracao_minutos: duracaoMin,
      message: `Acesso liberado por ${duracaoMin} minutos`,
      gateway_info: gatewayInfoTrial,
    });
  } catch (err) {
    console.error("Erro em liberarPixTrial:", err);
    res.status(500).json({ message: "Erro ao liberar acesso free" });
  }
};

// Helpers do fluxo de cartao reaproveitados pela cobranca de assinatura SaaS (assinaturaController).
exports.helpersMp = { lookupBin, splitNome, MP_ERROR_MESSAGES, MP_ERROR_FALLBACK };
