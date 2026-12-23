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
};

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
  CONFIG_PADRAO, sanitizarConfig, gerarCodigo, hashCodigo, codigoConfere, mensagemCodigo,
};
