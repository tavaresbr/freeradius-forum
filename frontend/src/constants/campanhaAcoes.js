// Destinos do botao de cada item da campanha. O link final e' montado no servidor
// (backend/src/utils/campanhaAcao.js); aqui so ficam rotulos e dicas dos campos.
export const ACOES = [
  { id: "whatsapp",  nome: "WhatsApp",  valorRotulo: "Número com DDD", valorDica: "(93) 99234-2949", msgRotulo: "Mensagem pronta (o cliente já recebe digitada)", msgDica: "Olá! Vi a oferta de 500 mega e quero contratar.", botao: "Chamar no WhatsApp" },
  { id: "telegram",  nome: "Telegram",  valorRotulo: "Usuário ou link", valorDica: "@suaempresa ou https://t.me/suaempresa", botao: "Falar no Telegram" },
  { id: "facebook",  nome: "Facebook",  valorRotulo: "Página ou link", valorDica: "suaempresa ou https://facebook.com/suaempresa", botao: "Ver no Facebook" },
  { id: "instagram", nome: "Instagram", valorRotulo: "Usuário ou link", valorDica: "@suaempresa ou https://instagram.com/suaempresa", botao: "Ver no Instagram" },
  { id: "x",         nome: "X (Twitter)", valorRotulo: "Usuário ou link", valorDica: "@suaempresa ou https://x.com/suaempresa", botao: "Ver no X" },
  { id: "site",      nome: "Site",      valorRotulo: "Link do site", valorDica: "https://...", botao: "Saiba mais" },
  { id: "ligar",     nome: "Ligar",     valorRotulo: "Telefone com DDD", valorDica: "(93) 3333-0000", botao: "Ligar agora" },
  { id: "email",     nome: "E-mail",    valorRotulo: "E-mail", valorDica: "contato@suaempresa.com.br", msgRotulo: "Assunto pronto (opcional)", msgDica: "Quero contratar fibra", botao: "Enviar e-mail" },
];

export const ACAO_NENHUMA = { id: "nenhum", nome: "Nenhum" };
export const acaoPorId = (id) => ACOES.find((a) => a.id === id) || null;
