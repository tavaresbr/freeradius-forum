const db = require("../../db");
const { normalizarMac, normalizarIp } = require("../utils/entradaSegura");
const { normalizarTelefone } = require("../services/whatsappNotify");
const { temRecurso } = require("../utils/assinatura");
const { numeroPadrao } = require("../utils/numeroEnvio");
const cel = require("../utils/celularPortal");
const { estiloSeguro } = require("../utils/portalConfigVisual");

// Portal "Cadastro por celular": pede o numero do celular e, se a empresa quiser, confirma que o numero e' do cliente
// com um codigo de 6 digitos enviado pelo WhatsApp da empresa. Depois da confirmacao a liberacao e' a do portal Lead
// (leadLogin: plano Lead, username = telefone, aceite LGPD, WhatsApp de credenciais, gateway_info multi-vendor).

// Empresa pelo equipamento (nunca do corpo) + o portal celular dessa empresa.
async function resolverPortal(body) {
  const mikrotikId = Number(body.mikrotik_id);
  const portalId = Number(body.portal_id);
  if (!Number.isInteger(mikrotikId) || mikrotikId <= 0) return null;
  const [[mtk]] = await db.execute("SELECT empresa_id FROM mikrotiks WHERE id = ?", [mikrotikId]);
  if (!mtk?.empresa_id) return null;
  let portal;
  if (Number.isInteger(portalId) && portalId > 0) {
    [[portal]] = await db.execute("SELECT id, configuracoes FROM portais WHERE id = ? AND empresa_id = ? AND tipo = 'celular'", [portalId, mtk.empresa_id]);
  } else {
    [[portal]] = await db.execute("SELECT id, configuracoes FROM portais WHERE empresa_id = ? AND tipo = 'celular' ORDER BY id LIMIT 1", [mtk.empresa_id]);
  }
  if (!portal) return null;
  let bruto = {};
  try { bruto = JSON.parse(portal.configuracoes || "{}"); } catch (e) { /* padrao */ }
  return { empresaId: mtk.empresa_id, mikrotikId, portalId: portal.id, cfg: cel.sanitizarConfig(bruto) };
}

// Publico: configuracao visual/de comportamento da tela.
exports.getConfig = async (req, res) => {
  const id = Number(req.params.id);
  const empresaId = Number(req.query.empresa_id);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(empresaId) || empresaId <= 0) return res.status(400).json({});
  try {
    const [[p]] = await db.query(
      "SELECT configuracoes, logo_url, cor_primaria, cor_fundo, custom_css FROM portais WHERE id = ? AND empresa_id = ? AND tipo = 'celular'", [id, empresaId]);
    if (!p) return res.status(404).json({});
    let bruto = {};
    try { bruto = JSON.parse(p.configuracoes || "{}"); } catch (e) { /* padrao */ }
    const cfg = cel.sanitizarConfig(bruto);
    // Campos visuais livres do editor (cores/fundos) seguem a mesma regra dos outros portais.
    const extra = { ...bruto, ...cfg, logo_url: p.logo_url, cor_primaria: p.cor_primaria, cor_fundo: p.cor_fundo, custom_css: p.custom_css };
    estiloSeguro(extra);
    res.json(extra);
  } catch (err) {
    console.error("Erro ao buscar config do portal celular:", err.message);
    res.status(500).json({});
  }
};

// Publico: envia o codigo por WhatsApp.
exports.enviarCodigo = async (req, res) => {
  try {
    const { telefone, mac: macBody } = req.body;
    const ip = normalizarIp(req.ip) || null;
    const mac = macBody ? normalizarMac(macBody) : null;
    if (!mac) return res.status(400).json({ message: "MAC inválido" });
    const tel = normalizarTelefone(telefone);
    if (!tel) return res.status(400).json({ message: "Celular inválido. Use DDD + número." });

    const r = await resolverPortal(req.body);
    if (!r) return res.status(400).json({ message: "Requisição inválida" });
    if (!r.cfg.exigir_codigo) return res.status(400).json({ message: "Este portal não usa código." });

    // Limites (por celular, aparelho e IP) para nao virar disparador de WhatsApp.
    const [[porTel]] = await db.query("SELECT COUNT(*) n FROM celular_codigos WHERE empresa_id = ? AND telefone = ? AND criado_em > NOW() - INTERVAL 10 MINUTE", [r.empresaId, tel]);
    const [[porMac]] = await db.query("SELECT COUNT(*) n FROM celular_codigos WHERE empresa_id = ? AND mac = ? AND criado_em > NOW() - INTERVAL 10 MINUTE", [r.empresaId, mac]);
    const [[porIp]] = ip ? await db.query("SELECT COUNT(*) n FROM celular_codigos WHERE ip = ? AND criado_em > NOW() - INTERVAL 1 HOUR", [ip]) : [[{ n: 0 }]];
    if (porTel.n >= cel.MAX_CODIGOS_POR_TELEFONE || porMac.n >= cel.MAX_CODIGOS_POR_APARELHO || porIp.n >= cel.MAX_CODIGOS_POR_IP) {
      return res.status(429).json({ message: "Muitos códigos pedidos. Aguarde alguns minutos e tente de novo." });
    }

    if (!(await temRecurso(r.empresaId, "whatsapp"))) {
      return res.status(503).json({ message: "Não foi possível enviar o código agora. Procure o atendimento." });
    }

    const codigo = cel.gerarCodigo();
    // Pedido novo invalida os anteriores deste celular (so o ultimo codigo vale).
    await db.query("UPDATE celular_codigos SET usado_em = NOW() WHERE empresa_id = ? AND telefone = ? AND usado_em IS NULL", [r.empresaId, tel]);
    const [ins] = await db.query(
      `INSERT INTO celular_codigos (empresa_id, telefone, mac, ip, codigo_hash, expira_em)
       VALUES (?, ?, ?, ?, ?, NOW() + INTERVAL ${cel.VALIDADE_MIN} MINUTE)`,
      [r.empresaId, tel, mac, ip, cel.hashCodigo(r.empresaId, tel, codigo)]
    );

    try {
      const { enviarMensagemEstrita } = require("./whatsappController");
      const [[emp]] = await db.query("SELECT nome FROM empresas WHERE id = ?", [r.empresaId]);
      await enviarMensagemEstrita(tel, cel.mensagemCodigo(codigo, emp?.nome), r.empresaId, await numeroPadrao(r.empresaId));
    } catch (err) {
      await db.query("DELETE FROM celular_codigos WHERE id = ?", [ins.insertId]);
      console.warn("[celular-portal] envio do codigo falhou:", err.message);
      return res.status(502).json({ message: "Não foi possível enviar o código agora. Tente de novo em instantes." });
    }
    return res.json({ success: true, validade_minutos: cel.VALIDADE_MIN });
  } catch (err) {
    console.error("Erro ao enviar codigo do portal celular:", err.message);
    return res.status(500).json({ message: "Erro interno" });
  }
};

// Publico: confere o codigo (se a empresa exige) e libera o acesso pelo fluxo do portal Lead.
exports.entrar = async (req, res) => {
  try {
    const { nome, telefone, codigo, mac: macBody, aceite } = req.body;
    const mac = macBody ? normalizarMac(macBody) : null;
    if (!mac) return res.status(400).json({ message: "MAC inválido" });
    const tel = normalizarTelefone(telefone);
    if (!tel) return res.status(400).json({ message: "Celular inválido. Use DDD + número." });
    if (aceite !== true) return res.status(400).json({ message: "É preciso aceitar os termos para conectar." });

    const r = await resolverPortal(req.body);
    if (!r) return res.status(400).json({ message: "Requisição inválida" });
    const nomeLimpo = typeof nome === "string" ? nome.trim().slice(0, 120) : "";
    if (r.cfg.pedir_nome && !nomeLimpo) return res.status(400).json({ message: "Informe seu nome." });

    if (r.cfg.exigir_codigo) {
      const MSG = "Código inválido ou expirado.";
      const [[linha]] = await db.query(
        `SELECT id, mac, codigo_hash, tentativas FROM celular_codigos
          WHERE empresa_id = ? AND telefone = ? AND usado_em IS NULL AND expira_em > NOW() ORDER BY id DESC LIMIT 1`,
        [r.empresaId, tel]);
      if (!linha) return res.status(400).json({ message: MSG });
      if (linha.tentativas >= cel.MAX_TENTATIVAS) {
        await db.query("UPDATE celular_codigos SET usado_em = NOW() WHERE id = ?", [linha.id]);
        return res.status(400).json({ message: "Muitas tentativas. Peça um código novo." });
      }
      // O codigo so vale no aparelho que o pediu.
      if (normalizarMac(linha.mac) !== mac || !cel.codigoConfere(r.empresaId, tel, codigo, linha.codigo_hash)) {
        await db.query("UPDATE celular_codigos SET tentativas = tentativas + 1 WHERE id = ?", [linha.id]);
        return res.status(400).json({ message: MSG });
      }
      // Uso unico, de forma atomica (duas requisicoes com o mesmo codigo nao passam as duas).
      const [uso] = await db.query("UPDATE celular_codigos SET usado_em = NOW() WHERE id = ? AND usado_em IS NULL", [linha.id]);
      if (!uso.affectedRows) return res.status(400).json({ message: MSG });
    }

    // Libera pelo fluxo do portal Lead com o celular ja normalizado (mesmo username em qualquer formatacao digitada).
    req.body = { nome: nomeLimpo || null, telefone: tel, mac, ip: req.body.ip, mikrotik_id: r.mikrotikId };
    return require("./leadController").leadLogin(req, res);
  } catch (err) {
    console.error("Erro no login do portal celular:", err.message);
    return res.status(500).json({ message: "Erro interno" });
  }
};
