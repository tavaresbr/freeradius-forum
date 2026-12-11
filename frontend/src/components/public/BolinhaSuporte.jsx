import React, { useState } from "react";
import { MessageCircle, X, Phone } from "lucide-react";
import { WHATSAPP, TELEFONE } from "../../constants/siteSeo";

// Bolinha de contato/suporte das paginas publicas do site (landing, login, registro).
// Abre um pop-up com o numero e o botao que leva ao WhatsApp.
export default function BolinhaSuporte({ mensagem = "Olá! Gostaria de falar com o suporte." }) {
  const [aberto, setAberto] = useState(false);
  const link = `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(mensagem)}`;
  return (
    <div className="fixed bottom-4 right-4 sm:bottom-5 sm:right-5 z-40 flex flex-col items-end gap-3 print:hidden">
      {aberto && (
        <div role="dialog" aria-label="Contato e suporte" className="w-72 max-w-[calc(100vw-2rem)] bg-white border border-nevoa-linha rounded-painel shadow-xl overflow-hidden">
          <div className="flex items-center justify-between bg-tinta text-white px-4 py-3">
            <span className="font-semibold text-sm">Contato e suporte</span>
            <button type="button" onClick={() => setAberto(false)} aria-label="Fechar" className="cursor-pointer"><X size={16} /></button>
          </div>
          <div className="p-4 space-y-3 text-apex-900">
            <p className="text-sm">Precisa de ajuda? Fale com a nossa equipe pelo WhatsApp.</p>
            <p className="flex items-center gap-2 text-sm font-mono"><Phone size={14} className="text-aovivo" />{TELEFONE}</p>
            <a href={link} target="_blank" rel="noopener noreferrer" className="block text-center bg-aovivo hover:opacity-90 text-white text-sm font-semibold rounded-controle px-3 py-2.5">Chamar no WhatsApp</a>
          </div>
        </div>
      )}
      <button type="button" onClick={() => setAberto((v) => !v)} aria-label="Contato e suporte" aria-expanded={aberto}
        className="w-14 h-14 rounded-full bg-green-500 hover:bg-green-600 text-white shadow-lg flex items-center justify-center cursor-pointer">
        {aberto ? <X size={24} /> : <MessageCircle size={26} />}
      </button>
    </div>
  );
}
