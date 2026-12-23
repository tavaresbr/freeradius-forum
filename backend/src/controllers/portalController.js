const { validarConfigVisual, corValida, estiloSeguro } = require('../utils/portalConfigVisual');
const { criarComLimite } = require('../utils/limitePlano');
const { urlHttpSegura, urlPortalSegura } = require('../utils/entradaSegura');
const db = require("../../db");
const { motivoCampanhaInutilizavel } = require("../utils/campanhaAtiva");
const { DEFAULT_WHATSAPP_TEMPLATE } = require("../constants/whatsappDefaults");
const { normalizarCampos } = require("../utils/camposPortal");
const { sanitizarMenu, botoesPublicos } = require("../utils/menuPortal");
const { sanitizarConfig: sanitizarConfigCelular } = require("../utils/celularPortal");

exports.listarPortais = async (req, res) => {
  try {
    const [portais] = await db.query(`
      SELECT p.*,
        pt.nome as template_nome,
        (SELECT COUNT(*) FROM mikrotiks WHERE portal_id = p.id) as mikrotiks_vinculados
      FROM portais p
      LEFT JOIN portal_templates pt ON pt.id = p.template_id
      WHERE p.empresa_id = ?
      ORDER BY p.tipo, p.nome
    `, [req.empresa_id]);
    res.json(portais);
  } catch (err) {
    console.error("Erro ao listar portais:", err);
    res.status(500).json({ message: "Erro ao listar portais" });
  }
};

exports.criarPortal = async (req, res) => {
  const {
    nome, slug, descricao, html_content, url_redirect,
    template_id, custom_css, logo_url, cor_primaria, cor_fundo,
    campos_cadastro, mostrar_planos, mostrar_lgpd
  } = req.body;
  const tipoNovo = ["menu", "celular"].includes(req.body.tipo) ? req.body.tipo : "custom";
  if (!nome || !slug) return res.status(400).json({ message: "Nome e slug são obrigatórios" });
  if (url_redirect && !urlPortalSegura(String(url_redirect))) {
    return res.status(400).json({ message: "URL de redirecionamento inválida (use http:// ou https://)" });
  }

  try {
    const [existing] = await db.query("SELECT id FROM portais WHERE slug = ? AND empresa_id = ?", [slug, req.empresa_id]);
    if (existing.length > 0) return res.status(400).json({ message: "Já existe um portal com esse slug" });

    // If template_id provided but no html_content, load from template
    let finalHtml = html_content || null;
    if (template_id && !html_content) {
      const [[tmpl]] = await db.query("SELECT html_template FROM portal_templates WHERE id = ?", [template_id]);
      if (tmpl) finalHtml = tmpl.html_template;
    }

    // Limite do plano: checar + inserir sob trava, com reconferencia (pedidos simultaneos nao furam o plano).
    const r = await criarComLimite(req.empresa_id, "portais", {
      inserir: async () => { const [ins] = await db.execute(
      `INSERT INTO portais (empresa_id, nome, slug, tipo, url_redirect, html_content, descricao,
        template_id, custom_css, logo_url, cor_primaria, cor_fundo, campos_cadastro, mostrar_planos, mostrar_lgpd,
        whatsapp_template)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.empresa_id, nome, slug, tipoNovo,
        url_redirect || null,
        finalHtml,
        descricao || null,
        template_id || null,
        custom_css || null,
        logo_url || null,
        cor_primaria || '#3B82F6',
        cor_fundo || '#0f111a',
        campos_cadastro ? JSON.stringify(campos_cadastro) : null,
        mostrar_planos ? 1 : 0,
        mostrar_lgpd !== undefined ? (mostrar_lgpd ? 1 : 0) : 1,
        DEFAULT_WHATSAPP_TEMPLATE
      ]
    );
        // Menu de portais: endereço próprio (leva o id) e configuração inicial vazia.
        if (tipoNovo === "menu") {
          await db.execute(
            "UPDATE portais SET url_redirect = ?, configuracoes = ? WHERE id = ? AND empresa_id = ?",
            [`/menu-portal?pid=${ins.insertId}`, JSON.stringify(sanitizarMenu({ botoes: [] }).config), ins.insertId, req.empresa_id]
          );
        }
        // Cadastro por celular: endereço próprio (leva o id) e configuração padrão (código por WhatsApp ligado).
        if (tipoNovo === "celular") {
          await db.execute(
            "UPDATE portais SET url_redirect = ?, configuracoes = ? WHERE id = ? AND empresa_id = ?",
            [`/cadastro-celular?pid=${ins.insertId}`, JSON.stringify(sanitizarConfigCelular({})), ins.insertId, req.empresa_id]
          );
        }
        return ins.insertId; },
      desfazer: async (id) => { await db.execute("DELETE FROM portais WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]); },
    });
    if (!r.ok) return res.status(r.status).json({ message: r.mensagem, ...(r.status === 403 ? { code: "LIMITE_PLANO" } : {}) });
    res.status(201).json({ message: "Portal criado com sucesso", id: r.resultado });
  } catch (err) {
    console.error("Erro ao criar portal:", err);
    res.status(500).json({ message: "Erro ao criar portal" });
  }
};

exports.atualizarPortal = async (req, res) => {
  const { id } = req.params;
  const {
    nome, descricao, html_content, url_redirect,
    template_id, custom_css, logo_url, cor_primaria, cor_fundo,
    campos_cadastro, mostrar_planos, mostrar_lgpd, configuracoes,
    whatsapp_enabled, whatsapp_template,
  } = req.body;
  if (url_redirect && !urlPortalSegura(String(url_redirect))) {
    return res.status(400).json({ message: "URL de redirecionamento inválida (use http:// ou https://)" });
  }

  try {
    const [[portal]] = await db.query("SELECT * FROM portais WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });

    // If template_id provided but no html_content, load from template
    let finalHtml = html_content ?? portal.html_content;
    if (template_id && !html_content) {
      const [[tmpl]] = await db.query("SELECT html_template FROM portal_templates WHERE id = ?", [template_id]);
      if (tmpl) finalHtml = tmpl.html_template;
    }

    // Campos do formulario (visivel/obrigatorio): higieniza o que o admin enviou.
    // Aceita configuracoes como objeto ou como string JSON (o resto segue igual).
    let configuracoesFinal = configuracoes;
    if (typeof configuracoesFinal === 'string') {
      try { configuracoesFinal = JSON.parse(configuracoesFinal); } catch (e) { /* mantem a string original */ }
    }
    if (portal.tipo === 'menu' && configuracoesFinal && typeof configuracoesFinal === 'object') {
      // A imagem de fundo so muda pelo upload (POST/DELETE /:id/fundo): nunca vem do corpo do PUT.
      let guardadaMenu = {};
      try { guardadaMenu = JSON.parse(portal.configuracoes || '{}'); } catch (e) { /* sem imagem */ }
      const m = sanitizarMenu({ ...configuracoesFinal, fundo_imagem: guardadaMenu.fundo_imagem });
      if (m.erro) return res.status(400).json({ error: m.erro, message: m.erro });
      const ids = [...new Set(m.config.botoes.map((b) => b.portal_destino_id))];
      if (ids.length) {
        const [ok] = await db.query(
          `SELECT id FROM portais WHERE empresa_id = ? AND tipo <> 'menu' AND url_redirect IS NOT NULL AND id IN (${ids.map(() => '?').join(',')})`,
          [req.empresa_id, ...ids]
        );
        if (ok.length !== ids.length) return res.status(400).json({ error: 'Portal de destino inválido.', message: 'Portal de destino inválido.' });
      }
      configuracoesFinal = m.config;
    }
    if (portal.tipo === 'celular' && configuracoesFinal && typeof configuracoesFinal === 'object') {
      // A imagem de fundo so muda pelo upload (POST/DELETE /:id/fundo): nunca vem do corpo do PUT.
      let guardada = {};
      try { guardada = JSON.parse(portal.configuracoes || '{}'); } catch (e) { /* sem imagem */ }
      configuracoesFinal = sanitizarConfigCelular({ ...configuracoesFinal, fundo_imagem: guardada.fundo_imagem });
    }
    if (configuracoesFinal && typeof configuracoesFinal === 'object' && configuracoesFinal.campos !== undefined) {
      configuracoesFinal = { ...configuracoesFinal, campos: normalizarCampos(configuracoesFinal.campos) };
    }
    // link_portal_url vai para window.location.href no portal publico: so http(s) ou caminho relativo.
    if (configuracoesFinal && typeof configuracoesFinal === 'object' && configuracoesFinal.link_portal_url) {
      const l = String(configuracoesFinal.link_portal_url).trim();
      if (!(/^\/(?![\/\\])/.test(l) || urlHttpSegura(l))) {
        return res.status(400).json({ error: 'Link do portal inválido (use http://, https:// ou um caminho do site)' });
      }
    }
    // Editor Visual: cores hex e tamanhos limitados (nada de lixo no JSON do portal).
    if (configuracoesFinal && typeof configuracoesFinal === 'object') {
      const v = validarConfigVisual(configuracoesFinal);
      if (!v.ok) return res.status(400).json({ error: v.erro, message: v.erro });
    }
    for (const c of [cor_primaria, cor_fundo]) {
      if (c && !corValida(String(c))) {
        return res.status(400).json({ error: 'Cor inválida (use o formato #RRGGBB)', message: 'Cor inválida (use o formato #RRGGBB)' });
      }
    }
    const configJson = configuracoesFinal
      ? (typeof configuracoesFinal === 'string' ? configuracoesFinal : JSON.stringify(configuracoesFinal))
      : portal.configuracoes;

    await db.execute(
      `UPDATE portais SET
        nome = ?, descricao = ?, html_content = ?, url_redirect = ?,
        template_id = ?, custom_css = ?, logo_url = ?, cor_primaria = ?, cor_fundo = ?,
        campos_cadastro = ?, mostrar_planos = ?, mostrar_lgpd = ?, configuracoes = ?,
        whatsapp_enabled = ?, whatsapp_template = ?
       WHERE id = ? AND empresa_id = ?`,
      [
        nome || portal.nome,
        descricao ?? portal.descricao,
        finalHtml,
        (portal.tipo === 'menu' || portal.tipo === 'celular') ? portal.url_redirect : (url_redirect ?? portal.url_redirect),
        template_id !== undefined ? (template_id || null) : portal.template_id,
        custom_css !== undefined ? custom_css : portal.custom_css,
        logo_url !== undefined ? logo_url : portal.logo_url,
        cor_primaria || portal.cor_primaria || '#3B82F6',
        cor_fundo || portal.cor_fundo || '#0f111a',
        campos_cadastro ? JSON.stringify(campos_cadastro) : (portal.campos_cadastro || null),
        mostrar_planos !== undefined ? (mostrar_planos ? 1 : 0) : portal.mostrar_planos,
        mostrar_lgpd !== undefined ? (mostrar_lgpd ? 1 : 0) : portal.mostrar_lgpd,
        configJson,
        whatsapp_enabled !== undefined ? (whatsapp_enabled ? 1 : 0) : portal.whatsapp_enabled,
        whatsapp_template !== undefined ? whatsapp_template : portal.whatsapp_template,
        id,
        req.empresa_id
      ]
    );
    res.json({ message: "Portal atualizado", salvo_em: new Date().toISOString() });
  } catch (err) {
    console.error("Erro ao atualizar portal:", err);
    res.status(500).json({ message: "Erro ao atualizar portal" });
  }
};

// Variaveis fake para preview/teste de template de WhatsApp
const FAKE_VARS = {
  nome: "Joao da Silva",
  username: "12345678900",
  password: "12345678900",
  plano: "Plano 1 Hora",
  duracao: 60,
  velocidade: "10M/50M",
  valor: "R$ 5,00",
  empresa: "Hotspot Demo",
  login_url: "http://hotspot.local/login?username=12345678900&password=12345678900",
  expira_em: "01/01/2026 10:00",
  cpf: "123.456.789-00",
};

function renderFakeTemplate(template) {
  if (!template) return "";
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => {
    const v = FAKE_VARS[k];
    return v === undefined || v === null ? "" : String(v);
  });
}

// POST /api/portais/:id/whatsapp-preview - retorna o template renderizado com variaveis fake
exports.whatsappPreview = async (req, res) => {
  const { id } = req.params;
  try {
    const [[portal]] = await db.query(
      "SELECT whatsapp_template FROM portais WHERE id = ? AND empresa_id = ?",
      [id, req.empresa_id]
    );
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });

    const template = req.body?.template ?? portal.whatsapp_template ?? "";
    const preview = renderFakeTemplate(template);
    res.json({ preview, vars: FAKE_VARS });
  } catch (err) {
    console.error("Erro no preview WhatsApp:", err);
    res.status(500).json({ message: "Erro ao gerar preview" });
  }
};

// POST /api/portais/:id/whatsapp-teste - envia mensagem de teste real para um numero
exports.whatsappTeste = async (req, res) => {
  const { id } = req.params;
  const { telefone, template } = req.body || {};
  if (!telefone) return res.status(400).json({ message: "Telefone obrigatorio" });

  try {
    const [[portal]] = await db.query(
      "SELECT whatsapp_template FROM portais WHERE id = ? AND empresa_id = ?",
      [id, req.empresa_id]
    );
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });

    const tpl = template ?? portal.whatsapp_template ?? "";
    const mensagem = renderFakeTemplate(tpl);
    if (!mensagem.trim()) {
      return res.status(400).json({ message: "Template vazio" });
    }

    // Normalizacao por comprimento (ver whatsappNotify.normalizarTelefone).
    // NAO usar startsWith("55") — DDD 55 (RS) confunde com DDI.
    const telDigits = String(telefone).replace(/\D/g, "");
    let telComDDI;
    if (telDigits.length === 10 || telDigits.length === 11) telComDDI = `55${telDigits}`;
    else if (telDigits.length === 12 || telDigits.length === 13) telComDDI = telDigits;
    else return res.status(400).json({ message: "Telefone invalido (tamanho inesperado)" });

    if (await require("../utils/naoPerturbe").estaBloqueado(req.empresa_id, telComDDI)) {
      return res.status(409).json({ message: "Este número está na lista de não perturbe." });
    }

    const { enviarMensagemDireta } = require("./whatsappController");
    try {
      await enviarMensagemDireta(telComDDI, mensagem, req.empresa_id);
      await db.query(
        `INSERT INTO whatsapp_logs (empresa_id, portal_id, telefone, mensagem, contexto_tipo, status)
         VALUES (?, ?, ?, ?, 'teste', 'ok')`,
        [req.empresa_id, id, telComDDI, mensagem]
      );
      res.json({ ok: true, message: "Mensagem enviada", mensagem });
    } catch (sendErr) {
      const erroMsg = sendErr?.response?.data?.message || sendErr?.message || "erro";
      await db.query(
        `INSERT INTO whatsapp_logs (empresa_id, portal_id, telefone, mensagem, contexto_tipo, status, erro_msg)
         VALUES (?, ?, ?, ?, 'teste', 'erro', ?)`,
        [req.empresa_id, id, telComDDI, mensagem, String(erroMsg).slice(0, 500)]
      );
      res.status(500).json({ ok: false, message: erroMsg });
    }
  } catch (err) {
    console.error("Erro no teste WhatsApp:", err);
    res.status(500).json({ message: "Erro ao enviar teste" });
  }
};

exports.deletarPortal = async (req, res) => {
  const { id } = req.params;
  try {
    const [[portal]] = await db.query("SELECT tipo FROM portais WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });
    if (!["custom", "menu", "celular"].includes(portal.tipo)) return res.status(400).json({ message: "Não é possível remover portais built-in" });

    await db.execute("UPDATE mikrotiks SET portal_id = NULL WHERE portal_id = ? AND empresa_id = ?", [id, req.empresa_id]);
    await db.execute("DELETE FROM portais WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    res.json({ message: "Portal removido" });
  } catch (err) {
    console.error("Erro ao deletar portal:", err);
    res.status(500).json({ message: "Erro ao deletar portal" });
  }
};

exports.previewPortal = async (req, res) => {
  const { id } = req.params;
  try {
    const [[portal]] = await db.query("SELECT * FROM portais WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });

    if (portal.tipo === "custom" && portal.html_content) {
      let html = portal.html_content
        .replace(/\$\(mac\)/g, "AA:BB:CC:DD:EE:FF")
        .replace(/\$\(ip\)/g, "192.168.1.100")
        .replace(/\$\(mikrotik_id\)/g, "1");

      // Inject custom CSS if present
      if (portal.custom_css) {
        html = html.replace('</head>', `<style>${portal.custom_css}</style></head>`);
      }

      res.setHeader("Content-Type", "text/html");
      // CSP basica: o preview roda no dominio do painel, entao restringimos
      // enquadramento e definimos policy baseline pro HTML controlado pelo tenant.
      // sandbox sem allow-same-origin: o HTML do tenant roda em origem opaca e nao alcanca o
      // localStorage (admin_token) do painel, mesmo que um super admin abra o preview.
      res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'self' https:; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https:; script-src 'self' 'unsafe-inline' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https:");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.send(html);
    }

    if (portal.url_redirect) {
      // url_redirect do menu/celular ja tem "?pid=<id>": o separador tem que ser "&" (senao o pid vira "5?mac=...").
      const sep = portal.url_redirect.includes("?") ? "&" : "?";
      return res.redirect(portal.url_redirect + sep + "mac=AA:BB:CC:DD:EE:FF&ip=192.168.1.100&preview=1&empresa_id=" + req.empresa_id);
    }

    res.status(400).json({ message: "Portal sem conteúdo para preview" });
  } catch (err) {
    console.error("Erro no preview:", err);
    res.status(500).json({ message: "Erro ao gerar preview" });
  }
};

exports.uploadLogo = async (req, res) => {
  const { id } = req.params;
  try {
    if (!req.file) return res.status(400).json({ message: "Nenhuma imagem enviada" });

    const logoUrl = `/uploads/logos/${req.file.filename}`;

    // Update the logo_url inside the portal's 'configuracoes' JSON
    const [[portal]] = await db.query("SELECT configuracoes FROM portais WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });

    let config = {};
    try { config = JSON.parse(portal.configuracoes || '{}'); } catch (e) {}
    config.logo_url = logoUrl;

    await db.query(
      "UPDATE portais SET configuracoes = ?, logo_url = ? WHERE id = ? AND empresa_id = ?",
      [JSON.stringify(config), logoUrl, id, req.empresa_id]
    );

    res.json({ message: "Logo enviada com sucesso", logo_url: logoUrl });
  } catch (err) {
    console.error("Erro no upload de logo:", err);
    res.status(500).json({ message: "Erro ao fazer upload da logo" });
  }
};

// Imagem de fundo do portal "Cadastro por celular" (so desse tipo; o arquivo e' gravado pela rota com multer).
const fs = require('fs');
const path = require('path');
const { imagemFundoValida } = require('../utils/celularPortal');
const PASTAS_UPLOAD = [
  path.join(__dirname, '../../../frontend/dist/uploads/logos'),
  path.join(__dirname, '../../../frontend/public/uploads/logos'),
];
function apagarArquivoFundo(url) {
  if (!imagemFundoValida(url)) return;
  for (const pasta of PASTAS_UPLOAD) { try { fs.unlinkSync(path.join(pasta, path.basename(url))); } catch (e) { /* ja nao existe */ } }
}
// Fundo so existe nos portais celular e menu; cada tipo tem o seu higienizador.
async function portalComFundo(req) {
  const [[portal]] = await db.query("SELECT configuracoes, tipo FROM portais WHERE id = ? AND empresa_id = ? AND tipo IN ('celular','menu')", [req.params.id, req.empresa_id]);
  if (!portal) return null;
  let config = {};
  try { config = JSON.parse(portal.configuracoes || '{}'); } catch (e) { /* padrao */ }
  const sanitizar = portal.tipo === 'menu' ? (c) => sanitizarMenu(c).config || c : sanitizarConfigCelular;
  return { config, sanitizar };
}
exports.uploadFundo = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "Nenhuma imagem enviada" });
    const alvo = await portalComFundo(req);
    if (!alvo) { apagarArquivoFundo(`/uploads/logos/${req.file.filename}`); return res.status(404).json({ message: "Portal não encontrado" }); }
    const { config, sanitizar } = alvo;
    const url = `/uploads/logos/${req.file.filename}`;
    if (!imagemFundoValida(url)) return res.status(400).json({ message: "Imagem inválida" });
    apagarArquivoFundo(config.fundo_imagem);
    config.fundo_imagem = url;
    config.fundo_tipo = 'imagem';
    await db.query("UPDATE portais SET configuracoes = ? WHERE id = ? AND empresa_id = ?", [JSON.stringify(sanitizar(config)), req.params.id, req.empresa_id]);
    res.json({ message: "Imagem de fundo enviada", fundo_imagem: url });
  } catch (err) {
    console.error("Erro no upload do fundo:", err.message);
    res.status(500).json({ message: "Erro ao enviar a imagem de fundo" });
  }
};
// Remove a logo do portal (so arquivos gerados pelo upload de logo: /uploads/logos/portal-<id>-<timestamp>.<ext>).
exports.removerLogo = async (req, res) => {
  try {
    const [[portal]] = await db.query("SELECT configuracoes, logo_url FROM portais WHERE id = ? AND empresa_id = ?", [req.params.id, req.empresa_id]);
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });
    let config = {};
    try { config = JSON.parse(portal.configuracoes || '{}'); } catch (e) { /* padrao */ }
    delete config.logo_url;
    await db.query("UPDATE portais SET configuracoes = ?, logo_url = NULL WHERE id = ? AND empresa_id = ?", [JSON.stringify(config), req.params.id, req.empresa_id]);
    const url = String(portal.logo_url || '');
    if (/^\/uploads\/logos\/portal-\d+-\d+\.(jpg|png|gif|webp)$/.test(url)) {
      for (const pasta of PASTAS_UPLOAD) { try { fs.unlinkSync(path.join(pasta, path.basename(url))); } catch (e) { /* ja nao existe */ } }
    }
    res.json({ message: "Logo removida" });
  } catch (err) {
    console.error("Erro ao remover logo:", err.message);
    res.status(500).json({ message: "Erro ao remover a logo" });
  }
};
exports.removerFundo = async (req, res) => {
  try {
    const alvo = await portalComFundo(req);
    if (!alvo) return res.status(404).json({ message: "Portal não encontrado" });
    const { config, sanitizar } = alvo;
    apagarArquivoFundo(config.fundo_imagem);
    delete config.fundo_imagem;
    if (config.fundo_tipo === 'imagem') config.fundo_tipo = 'padrao';
    await db.query("UPDATE portais SET configuracoes = ? WHERE id = ? AND empresa_id = ?", [JSON.stringify(sanitizar(config)), req.params.id, req.empresa_id]);
    res.json({ message: "Imagem de fundo removida" });
  } catch (err) {
    console.error("Erro ao remover o fundo:", err.message);
    res.status(500).json({ message: "Erro ao remover a imagem de fundo" });
  }
};

exports.vincularCampanha = async (req, res) => {
  const portalId = parseInt(req.params.portalId, 10);
  const { campanha_ativa_id } = req.body;

  try {
    const [[portal]] = await db.query(
      "SELECT id FROM portais WHERE id = ? AND empresa_id = ?",
      [portalId, req.empresa_id]
    );
    if (!portal) return res.status(404).json({ message: "Portal não encontrado" });

    if (campanha_ativa_id) {
      // So vincula campanha que o portal consegue mostrar (ativa e com itens): senao o cliente seria
      // redirecionado ao pre-portal e voltaria sem ver nada.
      const motivo = await motivoCampanhaInutilizavel(campanha_ativa_id, req.empresa_id);
      if (motivo === "nao_encontrada") return res.status(400).json({ message: "Campanha não encontrada" });
      if (motivo === "inativa") return res.status(400).json({ message: "Campanha inativa. Ative a campanha antes de vincular ao portal." });
      if (motivo === "sem_itens") return res.status(400).json({ message: "Campanha sem itens. Adicione ao menos uma imagem ou vídeo antes de vincular." });
    }

    await db.execute(
      "UPDATE portais SET campanha_ativa_id = ? WHERE id = ? AND empresa_id = ?",
      [campanha_ativa_id || null, portalId, req.empresa_id]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("Erro ao vincular campanha ao portal:", err);
    res.status(500).json({ message: "Erro ao vincular campanha ao portal" });
  }
};

// Endpoint público: retorna config visual de um portal para a página pública renderizar
exports.getPortalConfig = async (req, res) => {
  const { tipo } = req.params;
  const empresa_id = req.query.empresa_id;
  if (!empresa_id) return res.status(400).json({ message: "empresa_id obrigatório" });

  try {
    const [[portal]] = await db.query(
      "SELECT configuracoes, cor_primaria, cor_fundo, logo_url, custom_css FROM portais WHERE tipo = ? AND empresa_id = ?",
      [tipo, empresa_id]
    );
    if (!portal) return res.json({});

    let config = {};
    if (portal.configuracoes) {
      try { config = JSON.parse(portal.configuracoes); } catch (e) {}
    }
    config.cor_primaria = portal.cor_primaria;
    config.cor_fundo = portal.cor_fundo;
    config.logo_url = portal.logo_url;
    config.custom_css = portal.custom_css;
    estiloSeguro(config);

    res.json(config);
  } catch (err) {
    console.error("Erro ao buscar config do portal:", err);
    res.status(500).json({});
  }
};

// Público: configuração do portal "Menu de portais" (só os botões ligados, com o destino já resolvido).
exports.getPortalMenu = async (req, res) => {
  const id = Number(req.params.id);
  const empresaId = Number(req.query.empresa_id);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(empresaId) || empresaId <= 0) return res.status(400).json({});
  try {
    const [[portal]] = await db.query(
      "SELECT configuracoes, logo_url FROM portais WHERE id = ? AND empresa_id = ? AND tipo = 'menu'", [id, empresaId]);
    if (!portal) return res.status(404).json({});
    let cfg = {};
    try { cfg = JSON.parse(portal.configuracoes || "{}"); } catch (e) { /* menu vazio */ }
    const ids = [...new Set((cfg.botoes || []).map((b) => Number(b.portal_destino_id)).filter((n) => Number.isInteger(n) && n > 0))];
    const porId = {};
    if (ids.length) {
      const [dest] = await db.query(
        `SELECT id, url_redirect FROM portais WHERE empresa_id = ? AND tipo <> 'menu' AND url_redirect IS NOT NULL AND (ativo IS NULL OR ativo = 1) AND id IN (${ids.map(() => '?').join(',')})`,
        [empresaId, ...ids]);
      dest.forEach((d) => { porId[d.id] = d; });
    }
    res.json({
      titulo: cfg.titulo || "Bem-vindo!", subtitulo: cfg.subtitulo || "", texto_rodape: cfg.texto_rodape || "",
      cor_fundo_1: cfg.cor_fundo_1, cor_fundo_2: cfg.cor_fundo_2, logo_url: portal.logo_url || "",
      fundo_tipo: cfg.fundo_tipo, fundo_cor1: cfg.fundo_cor1, fundo_escurecer: cfg.fundo_escurecer,
      fundo_imagem: imagemFundoValida(cfg.fundo_imagem) ? cfg.fundo_imagem : undefined,
      botoes: botoesPublicos(cfg.botoes, porId),
    });
  } catch (err) {
    console.error("Erro ao buscar menu do portal:", err);
    res.status(500).json({});
  }
};
