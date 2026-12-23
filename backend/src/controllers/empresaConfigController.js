const db = require("../../db");
const axios = require("axios");
const asaasClient = require("../utils/asaasClient");
const { mascararObjeto, preservarSegredos } = require("../utils/segredos");

// Campos aceitos por tipo (evita gravar JSON arbitrario) e, no WhatsApp, o que so a plataforma pode definir.
const CAMPOS_POR_TIPO = {
  mercadopago: ["public_key", "access_token", "client_id", "client_secret", "email_pagador", "webhook_secret"],
  // certificado_nome e webhook_token da Efí sao gravados so pelo servidor (upload / registro do webhook)
  efi: ["client_id", "client_secret", "chave_pix", "ambiente", "ativo", "payee_code", "cartao"],
  whatsapp: ["api_url", "api_key", "instance_name"],
  asaas: ["api_key", "ambiente", "ativo", "cartao"],
};
const WHATSAPP_SO_PLATAFORMA = ["api_url", "api_key"];

// GET /api/empresa-config/:tipo
exports.obterConfig = async (req, res) => {
  try {
    const { tipo } = req.params;
    const validTypes = ["mercadopago", "efi", "whatsapp", "asaas"];
    if (!validTypes.includes(tipo)) {
      return res.status(400).json({ message: "Tipo de configuração inválido" });
    }

    const [[config]] = await db.execute(
      "SELECT config_json FROM empresa_configs WHERE empresa_id = ? AND config_type = ?",
      [req.empresa_id, tipo]
    );

    if (!config) {
      return res.json({});
    }

    const parsed = typeof config.config_json === "string"
      ? JSON.parse(config.config_json)
      : config.config_json;

    res.json(mascararObjeto(parsed));
  } catch (err) {
    console.error("Erro ao obter config:", err);
    res.status(500).json({ message: "Erro ao obter configuração" });
  }
};

// POST /api/empresa-config/:tipo
exports.salvarConfig = async (req, res) => {
  try {
    const { tipo } = req.params;
    const validTypes = ["mercadopago", "efi", "whatsapp", "asaas"];
    if (!validTypes.includes(tipo)) {
      return res.status(400).json({ message: "Tipo de configuração inválido" });
    }

    const [[atualRow]] = await db.execute(
      "SELECT config_json FROM empresa_configs WHERE empresa_id = ? AND config_type = ?",
      [req.empresa_id, tipo]
    );
    const atual = atualRow
      ? (typeof atualRow.config_json === "string" ? JSON.parse(atualRow.config_json) : atualRow.config_json) || {}
      : {};

    // So os campos conhecidos, e so texto.
    const recebido = {};
    for (const k of CAMPOS_POR_TIPO[tipo]) {
      if (typeof req.body?.[k] === "string") recebido[k] = req.body[k].trim();
    }
    if (tipo === "whatsapp") {
      if (req.user?.role !== "super_admin") {
        // URL/chave da Evolution e nome de instancia de outra empresa: so a plataforma define.
        for (const k of WHATSAPP_SO_PLATAFORMA) delete recebido[k];
        if (recebido.instance_name && recebido.instance_name !== `empresa_${req.empresa_id}`) delete recebido.instance_name;
      }
    }
    if (tipo === "asaas") {
      if (recebido.ambiente !== undefined && !["sandbox", "producao"].includes(recebido.ambiente)) {
        return res.status(400).json({ message: "Ambiente inválido" });
      }
      for (const k of ["ativo", "cartao"]) {
        if (recebido[k] !== undefined) recebido[k] = recebido[k] === "1" ? "1" : "0";
      }
    }
    if (tipo === "efi") {
      if (recebido.ambiente !== undefined && !["producao", "homologacao"].includes(recebido.ambiente)) {
        return res.status(400).json({ message: "Ambiente inválido" });
      }
      if (recebido.chave_pix !== undefined && recebido.chave_pix.length > 77) {
        return res.status(400).json({ message: "Chave Pix inválida" });
      }
      for (const k of ["ativo", "cartao"]) {
        if (recebido[k] !== undefined) recebido[k] = recebido[k] === "1" ? "1" : "0";
      }
      // Identificador de conta (cartao): vai para o navegador do cliente, entao so letras e numeros.
      if (recebido.payee_code !== undefined) {
        recebido.payee_code = String(recebido.payee_code).trim();
        if (recebido.payee_code && !/^[a-zA-Z0-9]{16,64}$/.test(recebido.payee_code)) {
          return res.status(400).json({ message: "Identificador de conta inválido" });
        }
      }
    }
    const novo = preservarSegredos({ ...atual, ...recebido }, atual);
    const configJson = JSON.stringify(novo);

    await db.execute(
      `INSERT INTO empresa_configs (empresa_id, config_type, config_json)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE config_json = VALUES(config_json), atualizado_em = CURRENT_TIMESTAMP`,
      [req.empresa_id, tipo, configJson]
    );

    res.json({ success: true, message: "Configuração salva com sucesso" });
  } catch (err) {
    console.error("Erro ao salvar config:", err);
    if (req.params.tipo === "asaas" && asaasClient.erroEnumAsaas(err)) {
      return res.status(503).json({ message: asaasClient.MSG_MIGRATION_068 });
    }
    res.status(500).json({ message: "Erro ao salvar configuração" });
  }
};

// POST /api/empresa-config/mercadopago/testar
exports.testarConexaoMercadoPago = async (req, res) => {
  try {
    const [[config]] = await db.execute(
      "SELECT config_json FROM empresa_configs WHERE empresa_id = ? AND config_type = 'mercadopago'",
      [req.empresa_id]
    );

    if (!config) {
      return res.status(400).json({ message: "Configuração do Mercado Pago não encontrada" });
    }

    const parsed = typeof config.config_json === "string"
      ? JSON.parse(config.config_json)
      : config.config_json;

    if (!parsed.access_token) {
      return res.status(400).json({ message: "Access Token não configurado" });
    }

    const response = await axios.get("https://api.mercadopago.com/users/me", {
      headers: { Authorization: `Bearer ${parsed.access_token}` },
    });

    res.json({ success: true, usuario: response.data });
  } catch (err) {
    console.error("Erro ao testar conexão MP:", err.message);
    res.status(500).json({ message: "Falha na comunicação com Mercado Pago" });
  }
};
