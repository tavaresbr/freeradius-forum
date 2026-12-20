import React, { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Home, Server, Users, MessageCircle, Menu as MenuIcon, X, Package, Layout, CreditCard, Activity, Ticket, Megaphone, MessageSquare, ShieldCheck, Network, UserCog, Settings, BookOpen } from "lucide-react";

// Barra de navegação fixa do celular (só < lg): 5 botões, Chat no meio. "Menu" abre a gaveta com os demais atalhos.
export default function BarraInferior({ basePath, hasPermission, isSuperAdmin, podeAtendimento, badgeWa = 0 }) {
  const loc = useLocation();
  const nav = useNavigate();
  const [sheet, setSheet] = useState(false);
  const [chat, setChat] = useState({ disponivel: false, naoLidas: 0, aberto: false });

  useEffect(() => {
    const f = (e) => setChat((c) => ({ ...c, ...e.detail }));
    window.addEventListener("suporte:estado", f);
    return () => window.removeEventListener("suporte:estado", f);
  }, []);
  useEffect(() => { setSheet(false); }, [loc.pathname]);

  const pode = (k) => isSuperAdmin || hasPermission(k, "ver");
  const ativo = (path, exato) => (exato ? loc.pathname === path || loc.pathname === `${path}/` : loc.pathname.startsWith(path));

  // 2º botão: Equipamentos; quem não tem acesso vê Sessões ou Pagamentos.
  const segundo = pode("mikrotiks") ? { t: "Equip.", p: `${basePath}/mikrotiks`, I: Server }
    : pode("sessoes") ? { t: "Sessões", p: `${basePath}/sessoes`, I: Activity }
    : { t: "Pagam.", p: `${basePath}/pagamentos`, I: CreditCard };

  const botoes = [
    { t: "Início", p: basePath, I: Home, exato: true, ok: true },
    { ...segundo, ok: true },
    null,
    { t: "Clientes", p: `${basePath}/leads`, I: Users, ok: pode("leads") },
    { t: "Menu", menu: true, I: MenuIcon, ok: true },
  ];

  const atalhos = [
    { t: "Planos", p: `${basePath}/planos`, I: Package, k: "planos" },
    { t: "Portais", p: `${basePath}/portais`, I: Layout, k: "portais" },
    { t: "Pagamentos", p: `${basePath}/pagamentos`, I: CreditCard, k: "pagamentos" },
    { t: "Sessões", p: `${basePath}/sessoes`, I: Activity, k: "sessoes" },
    { t: "Vouchers", p: `${basePath}/vouchers`, I: Ticket, k: "portais" },
    { t: "Campanhas", p: `${basePath}/campanhas`, I: Megaphone, k: "portais" },
    ...(podeAtendimento ? [{ t: "WhatsApp", p: `${basePath}/atendimento`, I: MessageSquare, k: null, badge: badgeWa }] : []),
    { t: "Marco Civil", p: `${basePath}/compliance`, I: ShieldCheck, k: "compliance" },
    { t: "VPN", p: `${basePath}/vpn`, I: Network, k: "vpn" },
    { t: "Usuários", p: `${basePath}/usuarios`, I: UserCog, k: "usuarios" },
    { t: "Config.", p: `${basePath}/configuracoes`, I: Settings, k: "configuracoes" },
    { t: "Tutoriais", p: `${basePath}/comece-por-aqui`, I: BookOpen, k: null },
  ].filter((a) => !a.k || pode(a.k));

  const aoChat = () => {
    if (chat.disponivel) window.dispatchEvent(new Event("suporte:alternar"));
    else if (podeAtendimento) nav(`${basePath}/atendimento`);
  };

  return (
    <>
      {sheet && (
        <div className="lg:hidden fixed inset-0 z-50 print:hidden" role="dialog" aria-label="Mais atalhos">
          <button type="button" aria-label="Fechar" onClick={() => setSheet(false)} className="absolute inset-0 bg-[#0F2533]/50" />
          <div className="absolute inset-x-0 bottom-0 bg-white rounded-t-painel p-4 pb-24 shadow-xl max-h-[80dvh] overflow-y-auto">
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm font-semibold text-[#0F2533]">Mais atalhos</span>
              <button type="button" onClick={() => setSheet(false)} aria-label="Fechar" className="text-[#0F2533]/60 cursor-pointer"><X size={18} /></button>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {atalhos.map(({ t, p, I, badge }) => (
                <Link key={t} to={p} className="relative flex flex-col items-center gap-1 rounded-controle bg-[#EDF2F5] text-[#0F2533] py-3 px-1 text-[11px] text-center">
                  <I size={20} />
                  {t}
                  {badge > 0 && <span className="absolute top-1 right-2 min-w-4 h-4 px-1 rounded-full bg-[#D9423B] text-white text-[10px] flex items-center justify-center">{badge}</span>}
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}
      <nav aria-label="Navegação principal" className="lg:hidden fixed bottom-0 inset-x-0 z-[60] bg-white border-t border-[#D9E2E8] grid grid-cols-5 items-end px-1 pt-1 print:hidden" style={{ paddingBottom: "max(0.25rem, env(safe-area-inset-bottom))" }}>
        {botoes.map((b, i) => {
          if (!b) {
            return (
              <button key="chat" type="button" onClick={aoChat} aria-label="Falar com o suporte" className="relative justify-self-center -mt-6 mb-0.5 w-[60px] h-[60px] rounded-full bg-[#00A28F] text-white border-[5px] border-white shadow-lg flex items-center justify-center cursor-pointer">
                <MessageCircle size={24} />
                {chat.naoLidas > 0 && <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-[#D9423B] text-[11px] flex items-center justify-center">{chat.naoLidas}</span>}
              </button>
            );
          }
          if (!b.ok) return <span key={i} />;
          const on = b.menu ? sheet : ativo(b.p, b.exato);
          const cls = `relative flex flex-col items-center gap-0.5 py-1.5 text-[11px] ${on ? "text-[#0B6BFF] font-semibold" : "text-[#0F2533]/60"}`;
          const inner = (<>{on && <span className="absolute top-0 h-0.5 w-6 rounded-full bg-[#0B6BFF]" />}<b.I size={21} />{b.t}</>);
          return b.menu
            ? <button key={i} type="button" onClick={() => setSheet((v) => !v)} aria-expanded={sheet} className={`${cls} cursor-pointer`}>{inner}</button>
            : <Link key={i} to={b.p} className={cls}>{inner}</Link>;
        })}
      </nav>
    </>
  );
}
