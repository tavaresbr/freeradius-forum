import { estiloFundo } from "../../utils/estiloFundoCelular";
import { Gift, CreditCard, Ticket, User, Wifi, Star, Home, KeyRound } from "lucide-react";

export const ICONES_MENU = { presente: Gift, cartao: CreditCard, voucher: Ticket, usuario: User, wifi: Wifi, estrela: Star, casa: Home, chave: KeyRound };
export const ROTULOS_ICONE = { presente: "Presente", cartao: "Cartão", voucher: "Voucher", usuario: "Pessoa", wifi: "Wi-Fi", estrela: "Estrela", casa: "Casa", chave: "Chave" };

// Tela do portal "Menu de portais" (usada no portal público e na prévia do editor). Só fontes do sistema (walled garden).
export default function MenuPortalTela({ cfg, botoes, onEscolher, compacto = false }) {
  const c1 = cfg.cor_fundo_1 || "#0F2533";
  const c2 = cfg.cor_fundo_2 || "#0B6BFF";
  return (
    <div className={`flex flex-col items-center ${compacto ? "min-h-0 p-5" : "min-h-screen p-5"}`} style={{ background: `linear-gradient(160deg, ${c1}, ${c2})`, ...(estiloFundo(cfg) || {}), color: "#fff", fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" }}>
      <div className="w-full max-w-sm my-auto">
        {cfg.logo_url && <img src={cfg.logo_url} alt="" className="mx-auto mb-4 max-h-16 object-contain" />}
        <h1 className="text-2xl font-bold text-center">{cfg.titulo || "Bem-vindo!"}</h1>
        {cfg.subtitulo && <p className="text-center text-sm opacity-80 mt-1">{cfg.subtitulo}</p>}
        <div className="mt-6 space-y-3">
          {botoes.length === 0 && <p className="text-center text-sm opacity-80">Nenhuma opção disponível no momento.</p>}
          {botoes.map((b, i) => {
            const Icone = ICONES_MENU[b.icone] || Star;
            return (
              <button key={i} type="button" onClick={() => onEscolher && onEscolher(b)}
                className="w-full flex items-center gap-3 rounded-xl px-4 py-3.5 text-left font-semibold shadow-lg cursor-pointer"
                style={{ background: b.cor, color: "#fff" }}>
                <Icone size={22} className="shrink-0" />
                <span className="min-w-0">
                  <span className="block">{b.rotulo}</span>
                  {b.descricao && <span className="block text-xs font-normal opacity-85">{b.descricao}</span>}
                </span>
              </button>
            );
          })}
        </div>
        {cfg.texto_rodape && <p className="text-center text-xs opacity-70 mt-6">{cfg.texto_rodape}</p>}
      </div>
    </div>
  );
}
