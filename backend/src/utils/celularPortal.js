const crypto = require("crypto");

// Portal "Cadastro por celular": regras puras (config, codigo de confirmacao).
const VALIDADE_MIN = 10;
const MAX_TENTATIVAS = 5;
const MAX_CODIGOS_POR_TELEFONE = 3;   // por 10 min
const MAX_CODIGOS_POR_APARELHO = 5;   // por 10 min
const MAX_CODIGOS_POR_IP = 30;        // por hora

const CONFIG_PADRAO = {
  titulo: "WiFi Grátis",
  subtitulo: "Digite seu celular para acessar a internet",
  exigir_codigo: true,
  pedir_nome: true,
  texto_botao: "",
  fundo_tipo: "padrao",
  fundo_cor1: "#0F2533",
  fundo_cor2: "#0B6BFF",
  fundo_escurecer: 30,
};
const FUNDO_TIPOS = ["padrao", "cor", "degrade", "imagem"];
const HEX = /^#[0-9a-fA-F]{6}$/;
// So arquivos que o proprio upload gera (nunca uma URL qualquer): /uploads/logos/portal-fundo-<id>-<timestamp>.<ext>
const FUNDO_IMAGEM = /^\/uploads\/logos\/portal-fundo-\d+-\d+\.(jpg|png|gif|webp)$/;
function imagemFundoValida(v) { return typeof v === "string" && FUNDO_IMAGEM.test(v); }

function texto(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

// Higieniza o que o admin enviou (so campos conhecidos; booleanos de verdade).
function sanitizarConfig(entrada) {
  const e = entrada && typeof entrada === "object" ? entrada : {};
  return {
    titulo: texto(e.titulo, 80) || CONFIG_PADRAO.titulo,
    subtitulo: texto(e.subtitulo, 160) || CONFIG_PADRAO.subtitulo,
    exigir_codigo: e.exigir_codigo !== false,
    pedir_nome: e.pedir_nome !== false,
    texto_botao: texto(e.texto_botao, 30),
    fundo_tipo: FUNDO_TIPOS.includes(e.fundo_tipo) ? e.fundo_tipo : "padrao",
    fundo_cor1: typeof e.fundo_cor1 === "string" && HEX.test(e.fundo_cor1) ? e.fundo_cor1 : CONFIG_PADRAO.fundo_cor1,
    fundo_cor2: typeof e.fundo_cor2 === "string" && HEX.test(e.fundo_cor2) ? e.fundo_cor2 : CONFIG_PADRAO.fundo_cor2,
    fundo_escurecer: Number.isInteger(e.fundo_escurecer) && e.fundo_escurecer >= 0 && e.fundo_escurecer <= 70 ? e.fundo_escurecer : CONFIG_PADRAO.fundo_escurecer,
    ...(imagemFundoValida(e.fundo_imagem) ? { fundo_imagem: e.fundo_imagem } : {}),
  };
}

function gerarCodigo() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}

function hashCodigo(empresaId, telefone, codigo) {
  const segredo = process.env.JWT_SECRET || "";
  return crypto.createHmac("sha256", segredo).update(`${Number(empresaId)}:${telefone}:${codigo}`).digest("hex");
}

function codigoConfere(empresaId, telefone, codigo, hashGravado) {
  if (!/^\d{6}$/.test(String(codigo || ""))) return false;
  const a = Buffer.from(hashCodigo(empresaId, telefone, String(codigo)), "hex");
  const b = Buffer.from(String(hashGravado || ""), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function mensagemCodigo(codigo, empresaNome) {
  const nome = texto(empresaNome, 60);
  return `${codigo} é o seu código para conectar ao WiFi${nome ? ` (${nome})` : ""}.\nVale por ${VALIDADE_MIN} minutos. Não compartilhe com ninguém.`;
}

module.exports = {
  VALIDADE_MIN, MAX_TENTATIVAS, MAX_CODIGOS_POR_TELEFONE, MAX_CODIGOS_POR_APARELHO, MAX_CODIGOS_POR_IP,
  CONFIG_PADRAO, FUNDO_TIPOS, imagemFundoValida, sanitizarConfig, gerarCodigo, hashCodigo, codigoConfere, mensagemCodigo,
};
