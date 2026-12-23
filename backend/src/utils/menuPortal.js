// Portal "Menu de portais": uma tela com botões, cada um leva a outro portal da mesma empresa.
// Regras puras (sem banco): higienização da configuração e montagem dos botões públicos.
const HEX = /^#[0-9a-fA-F]{6}$/;
const ICONES = ["presente", "cartao", "voucher", "usuario", "wifi", "estrela", "casa", "chave"];
const MAX_BOTOES = 8;
const { imagemFundoValida } = require("./celularPortal");
// "padrao" = degradê das duas cores de sempre (cor_fundo_1/2); "cor" = cor sólida; "imagem" = upload do próprio sistema.
const FUNDO_TIPOS = ["padrao", "cor", "imagem"];

const texto = (v, max) => String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
const cor = (v, padrao) => (typeof v === "string" && HEX.test(v) ? v : padrao);

// Devolve a configuração limpa; `erro` quando algo é inválido de verdade.
function sanitizarMenu(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return { erro: "Configuração do menu inválida." };
  const brutos = cfg.botoes === undefined ? [] : cfg.botoes;
  if (!Array.isArray(brutos)) return { erro: "Lista de botões inválida." };
  if (brutos.length > MAX_BOTOES) return { erro: `No máximo ${MAX_BOTOES} botões.` };
  const botoes = [];
  for (const b of brutos) {
    if (!b || typeof b !== "object") return { erro: "Botão inválido." };
    const rotulo = texto(b.rotulo, 60);
    if (!rotulo) return { erro: "Todo botão precisa de um texto." };
    const destino = Number(b.portal_destino_id);
    if (!Number.isInteger(destino) || destino <= 0) return { erro: `Escolha o portal de destino do botão "${rotulo}".` };
    botoes.push({
      rotulo,
      descricao: texto(b.descricao, 100),
      icone: ICONES.includes(b.icone) ? b.icone : "estrela",
      cor: cor(b.cor, "#0B6BFF"),
      ativo: b.ativo !== false,
      portal_destino_id: destino,
    });
  }
  return {
    config: {
      titulo: texto(cfg.titulo, 120) || "Bem-vindo!",
      subtitulo: texto(cfg.subtitulo, 200),
      texto_rodape: texto(cfg.texto_rodape, 300),
      cor_fundo_1: cor(cfg.cor_fundo_1, "#0F2533"),
      cor_fundo_2: cor(cfg.cor_fundo_2, "#0B6BFF"),
      fundo_tipo: FUNDO_TIPOS.includes(cfg.fundo_tipo) ? cfg.fundo_tipo : "padrao",
      fundo_cor1: cor(cfg.fundo_cor1, "#0F2533"),
      fundo_escurecer: Number.isInteger(cfg.fundo_escurecer) && cfg.fundo_escurecer >= 0 && cfg.fundo_escurecer <= 70 ? cfg.fundo_escurecer : 30,
      ...(imagemFundoValida(cfg.fundo_imagem) ? { fundo_imagem: cfg.fundo_imagem } : {}),
      botoes,
    },
  };
}

// Botões que o cliente vê: só os ligados cujo destino existe (mesma empresa, com endereço e que não seja outro menu).
function botoesPublicos(botoes, destinosPorId) {
  const saida = [];
  for (const b of Array.isArray(botoes) ? botoes : []) {
    if (!b || b.ativo === false) continue;
    const d = destinosPorId[b.portal_destino_id];
    if (!d || !d.url_redirect) continue;
    saida.push({ rotulo: b.rotulo, descricao: b.descricao || "", icone: b.icone, cor: b.cor, url: d.url_redirect, portal_id: d.id });
  }
  return saida;
}

module.exports = { FUNDO_TIPOS, sanitizarMenu, botoesPublicos, ICONES, MAX_BOTOES };
