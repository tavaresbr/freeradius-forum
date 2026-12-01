// Destino do botao de cada item da campanha (WhatsApp, Telegram, redes sociais, site, ligar, e-mail).
// O admin escolhe UM destino e preenche so os campos dele; o link final (`link_destino`) e' montado AQUI,
// no servidor, entao o player e as metricas continuam lendo `link_destino` sem mudanca.
// Funcoes puras: devolvem { ok, valor } ou { ok:false, erro }.
const { validarLink } = require("./campanhaValidacao");

const TIPOS = ["whatsapp", "telegram", "facebook", "instagram", "x", "site", "ligar", "email"];
const MAX_VALOR = 500;
const MAX_ROTULO = 40;
const MAX_MSG_WHATSAPP = 500;
const MAX_ASSUNTO = 150;

// Redes: so estes dominios sao aceitos quando o admin cola um link (evita mandar o cliente para site de terceiros).
const REDES = {
  telegram:  { nome: "Telegram",  hosts: ["t.me", "telegram.me"],              base: "https://t.me/" },
  facebook:  { nome: "Facebook",  hosts: ["facebook.com", "fb.com", "fb.me"],   base: "https://www.facebook.com/" },
  instagram: { nome: "Instagram", hosts: ["instagram.com"],                     base: "https://www.instagram.com/" },
  x:         { nome: "X (Twitter)", hosts: ["x.com", "twitter.com"],            base: "https://x.com/" },
};

const vazio = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");
const limpo = (v) => (vazio(v) ? "" : String(v).trim());

// Telefone brasileiro so com digitos, com DDI 55 (decide pelo COMPRIMENTO, nao pelo prefixo: DDD 55 existe).
function telefoneBR(v) {
  const d = String(v || "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) return "55" + d;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return null;
}

function linkRede(tipo, valor) {
  const rede = REDES[tipo];
  const s = valor.trim();
  if (/^https?:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { return { ok: false, erro: `Link do ${rede.nome} inválido` }; }
    const host = u.hostname.toLowerCase().replace(/^(www|m|web)\./, "");
    if (!rede.hosts.includes(host)) {
      return { ok: false, erro: `O link precisa ser do ${rede.nome} (${rede.hosts[0]}). Para outro endereço use a opção Site` };
    }
    return { ok: true, valor: u.toString() };
  }
  const handle = s.replace(/^@/, "");
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(handle)) {
    return { ok: false, erro: `Usuário do ${rede.nome} inválido. Use só letras, números, ponto, traço ou sublinhado` };
  }
  return { ok: true, valor: rede.base + handle };
}

const EMAIL_RE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;

// Entrada: { acao_tipo, acao_valor, acao_mensagem, acao_rotulo } (nomes do banco) ou { tipo, valor, mensagem, rotulo }.
// Saida.valor: as 4 colunas + link_destino. Tipo vazio ou "nenhum" => tudo NULL (sem botao).
function resolverAcao(entrada) {
  const e = entrada || {};
  const tipo = limpo(e.acao_tipo ?? e.tipo).toLowerCase();
  const nulo = { acao_tipo: null, acao_valor: null, acao_mensagem: null, acao_rotulo: null, link_destino: null };
  if (!tipo || tipo === "nenhum") return { ok: true, valor: nulo };
  if (!TIPOS.includes(tipo)) return { ok: false, erro: "Tipo de ação inválido" };

  const valor = limpo(e.acao_valor ?? e.valor);
  const mensagem = limpo(e.acao_mensagem ?? e.mensagem);
  const rotulo = limpo(e.acao_rotulo ?? e.rotulo);
  if (!valor) return { ok: false, erro: "Preencha o destino do botão" };
  if (valor.length > MAX_VALOR) return { ok: false, erro: `O destino deve ter no máximo ${MAX_VALOR} caracteres` };
  if (rotulo.length > MAX_ROTULO) return { ok: false, erro: `O texto do botão deve ter no máximo ${MAX_ROTULO} caracteres` };

  let link;
  let msgGravar = null;
  if (tipo === "whatsapp") {
    const tel = telefoneBR(valor);
    if (!tel) return { ok: false, erro: "Número de WhatsApp inválido. Use DDD + número, ex.: (93) 99234-2949" };
    if (mensagem.length > MAX_MSG_WHATSAPP) return { ok: false, erro: `A mensagem deve ter no máximo ${MAX_MSG_WHATSAPP} caracteres` };
    link = `https://wa.me/${tel}` + (mensagem ? `?text=${encodeURIComponent(mensagem)}` : "");
    msgGravar = mensagem || null;
  } else if (REDES[tipo]) {
    const r = linkRede(tipo, valor);
    if (!r.ok) return r;
    link = r.valor;
  } else if (tipo === "site") {
    const r = validarLink(valor);
    if (!r.ok) return r;
    link = r.valor;
  } else if (tipo === "ligar") {
    const tel = telefoneBR(valor);
    if (!tel) return { ok: false, erro: "Telefone inválido. Use DDD + número" };
    link = `tel:+${tel}`;
  } else { // email
    if (!EMAIL_RE.test(valor)) return { ok: false, erro: "E-mail inválido" };
    if (mensagem.length > MAX_ASSUNTO) return { ok: false, erro: `O assunto deve ter no máximo ${MAX_ASSUNTO} caracteres` };
    link = `mailto:${valor}` + (mensagem ? `?subject=${encodeURIComponent(mensagem)}` : "");
    msgGravar = mensagem || null;
  }

  return {
    ok: true,
    valor: { acao_tipo: tipo, acao_valor: valor, acao_mensagem: msgGravar, acao_rotulo: rotulo || null, link_destino: link },
  };
}

module.exports = { TIPOS, REDES, resolverAcao, telefoneBR };
