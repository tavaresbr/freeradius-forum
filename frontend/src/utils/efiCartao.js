// Cartao pela Efí: troca os dados do cartao por um payment_token NO NAVEGADOR do cliente (biblioteca oficial
// da Efí, copia local em src/vendor). O numero, a validade e o CVV nunca vao para o nosso servidor.

const BANDEIRAS = ["visa", "mastercard", "amex", "elo", "hipercard"];

const erro = (mensagem) => new Error(mensagem);

/** Devolve o payment_token (string). Lanca Error com mensagem para o cliente quando nao consegue. */
export async function gerarTokenEfi({ conta, ambiente, numero, cvv, mes, ano, nome, cpf }) {
  if (!conta) throw erro("Pagamento com cartao indisponivel no momento. Use o PIX.");
  let EfiPay;
  try {
    EfiPay = (await import("../vendor/payment-token-efi.js")).default;
  } catch {
    throw erro("Nao foi possivel carregar o ambiente seguro do cartao. Atualize a pagina e tente novamente.");
  }

  let bandeira;
  try {
    bandeira = await EfiPay.CreditCard.setCardNumber(numero).verifyCardBrand();
  } catch {
    bandeira = null;
  }
  if (!bandeira || !BANDEIRAS.includes(bandeira)) {
    throw erro("Bandeira do cartao nao aceita. Use Visa, Mastercard, Elo, Amex ou Hipercard, ou pague com PIX.");
  }

  try {
    const r = await EfiPay.CreditCard
      .setAccount(conta)
      .setEnvironment(ambiente === "sandbox" ? "sandbox" : "production")
      .setCreditCardData({
        brand: bandeira,
        number: numero,
        cvv,
        expirationMonth: mes,
        expirationYear: ano,
        holderName: nome,
        holderDocument: cpf,
        reuse: false,
      })
      .getPaymentToken();
    if (r && typeof r.payment_token === "string" && r.payment_token) return r.payment_token;
  } catch (e) {
    // A biblioteca devolve { code, error, error_description }; so mostramos texto curto e sem dado do cartao.
    console.warn("[efi] token do cartao:", e?.code || e?.error || "falha");
  }
  throw erro("Nao foi possivel validar o cartao. Confira o numero, a validade e o CVV e tente novamente.");
}
