// Destinos do botao de cada item da campanha. O link final e' montado no servidor
// (backend/src/utils/campanhaAcao.js); aqui so ficam rotulos e dicas dos campos.
export const ACOES = [
  { id: "whatsapp",  nome: "WhatsApp",  valorRotulo: "Número com DDD", valorDica: "(93) 99234-2949", mascara: "telefone", msgRotulo: "Mensagem pronta (o cliente já recebe digitada)", msgDica: "Olá! Vi a oferta de 500 mega e quero contratar.", botao: "Chamar no WhatsApp" },
  { id: "telegram",  nome: "Telegram",  valorRotulo: "Usuário ou link", valorDica: "@suaempresa ou https://t.me/suaempresa", botao: "Falar no Telegram" },
  { id: "facebook",  nome: "Facebook",  valorRotulo: "Página ou link", valorDica: "suaempresa ou https://facebook.com/suaempresa", botao: "Ver no Facebook" },
  { id: "instagram", nome: "Instagram", valorRotulo: "Usuário ou link", valorDica: "@suaempresa ou https://instagram.com/suaempresa", botao: "Ver no Instagram" },
  { id: "x",         nome: "X (Twitter)", valorRotulo: "Usuário ou link", valorDica: "@suaempresa ou https://x.com/suaempresa", botao: "Ver no X" },
  { id: "site",      nome: "Site",      valorRotulo: "Link do site", valorDica: "https://...", botao: "Saiba mais" },
  { id: "ligar",     nome: "Ligar",     valorRotulo: "Telefone com DDD", valorDica: "(93) 3333-0000", mascara: "telefone", botao: "Ligar agora" },
  { id: "email",     nome: "E-mail",    valorRotulo: "E-mail", valorDica: "contato@suaempresa.com.br", msgRotulo: "Assunto pronto (opcional)", msgDica: "Quero contratar fibra", botao: "Enviar e-mail" },
];

export const ACAO_NENHUMA = { id: "nenhum", nome: "Nenhum" };
export const acaoPorId = (id) => ACOES.find((a) => a.id === id) || null;

// Link antigo do WhatsApp (api.whatsapp.com/send?phone=..&text=.. ou wa.me/<numero>?text=..) -> { valor, mensagem }.
// Serve para pre-preencher o destino WhatsApp de itens antigos; devolve null se nao for um link do WhatsApp.
export function dadosDoLinkWhatsapp(url) {
  let u;
  try { u = new URL(String(url || "").trim()); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (!["api.whatsapp.com", "web.whatsapp.com", "wa.me"].includes(host)) return null;
  const doCaminho = host === "wa.me" ? u.pathname.replace(/\D/g, "") : "";
  const numero = (u.searchParams.get("phone") || doCaminho).replace(/\D/g, "");
  if (!numero) return null;
  return { valor: numero, mensagem: u.searchParams.get("text") || "" };
}

// Mascara de telefone brasileiro: (93) 99234-2949, (93) 3333-0000 ou +55 (93) 99234-2949 (com DDI 55).
// Decide o DDI pelo COMPRIMENTO (mais de 11 digitos comecando em 55), nao pelo prefixo: DDD 55 existe (RS).
export function formatarTelefoneBR(valor) {
  const todos = String(valor || "").replace(/\D/g, "").slice(0, 13);
  const comDdi = todos.length > 11 && todos.startsWith("55");
  const d = comDdi ? todos.slice(2) : todos.slice(0, 11);
  let f = "";
  if (d.length === 0) f = "";
  else if (d.length <= 2) f = `(${d}`;
  else if (d.length <= 6) f = `(${d.slice(0, 2)}) ${d.slice(2)}`;
  else if (d.length <= 10) f = `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  else f = `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  return comDdi ? `+55 ${f}` : f;
}

// Digitando: apagar so um separador "(" ")" " " "-" nao muda os digitos e travaria o cursor; nesse caso tira o ultimo digito.
export function aplicarMascaraTelefone(novo, anterior = "") {
  const digitos = (v) => String(v || "").replace(/\D/g, "");
  if (String(novo).length < String(anterior).length && digitos(novo) === digitos(anterior)) {
    return formatarTelefoneBR(digitos(novo).slice(0, -1));
  }
  return formatarTelefoneBR(novo);
}
