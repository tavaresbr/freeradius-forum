import React, { useEffect, useRef, useState } from "react";
import { redirecionarHotspot } from "../../utils/hotspotRedirect";
import SessaoAtivaAviso from "../../components/public/SessaoAtivaAviso";
import { atributosPortal, estiloPortal } from "../../utils/estiloPortal";

// Portal "Cadastro por celular": o cliente digita o celular (e o nome, se a empresa pedir) e, quando a empresa exige,
// confirma com um código de 6 dígitos recebido no WhatsApp. A liberação é a do portal Lead (feita no servidor).
const mascaraCelular = (v) => {
  let d = String(v).replace(/\D/g, "").slice(0, 11);
  d = d.replace(/(\d{2})(\d)/, "($1) $2");
  return d.replace(/(\d{5})(\d)/, "$1-$2");
};
const ESPERA_REENVIO = 30;

export default function CadastroCelular() {
  const [cfg, setCfg] = useState({});
  const [ids, setIds] = useState({ mikrotik_id: "", portal_id: "", mac: "", ip: "" });
  const [form, setForm] = useState({ nome: "", telefone: "", aceite: false });
  const [etapa, setEtapa] = useState("dados"); // dados | codigo
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState(null);
  const [mensagem, setMensagem] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [espera, setEspera] = useState(0);
  const [sessaoAtiva, setSessaoAtiva] = useState(null);
  const campoCodigo = useRef(null);
  // Pré-visualização aberta pelo painel: mostra as telas, mas não envia código nem libera ninguém
  const [preview] = useState(() => new URLSearchParams(window.location.search).get("preview") === "1");

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    // portal_id (vindo do menu de portais) vale mais que o pid do endereço próprio
    const pid = p.get("portal_id") || p.get("pid") || "";
    setIds({ mikrotik_id: p.get("mikrotik_id") || "", portal_id: pid, mac: p.get("mac") || "", ip: p.get("ip") || "" });
    const emp = p.get("empresa_id");
    if (pid && emp) {
      fetch(`/api/celular-portal/${encodeURIComponent(pid)}?empresa_id=${encodeURIComponent(emp)}`)
        .then((r) => (r.ok ? r.json() : {})).then(setCfg).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (espera <= 0) return undefined;
    const t = setTimeout(() => setEspera((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [espera]);

  const exigeCodigo = cfg.exigir_codigo !== false;
  const pedeNome = cfg.pedir_nome !== false;
  const base = { mikrotik_id: ids.mikrotik_id, portal_id: ids.portal_id, telefone: form.telefone, mac: ids.mac };

  const post = async (url, corpo) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Não foi possível continuar.");
    return data;
  };

  const validarDados = () => {
    if (pedeNome && !form.nome.trim()) return "Informe seu nome.";
    if (form.telefone.replace(/\D/g, "").length !== 11) return "Informe o celular com DDD (11 dígitos).";
    if (!form.aceite) return "É preciso aceitar os termos para conectar.";
    return null;
  };

  const entrar = async (codigoDigitado) => {
    if (preview) { setMensagem("Pré-visualização: aqui o cliente seria conectado à internet."); return; }
    setEnviando(true); setErro(null);
    try {
      const data = await post("/api/celular-portal/entrar", { ...base, nome: form.nome, ip: ids.ip, aceite: form.aceite, ...(codigoDigitado ? { codigo: codigoDigitado } : {}) });
      if (data.requer_desconexao) { setSessaoAtiva(data); return; }
      setMensagem("Conectando à internet...");
      if (data.gateway && data.username) redirecionarHotspot(data.gateway, data.username, data.password, 1500, data.gateway_info);
    } catch (err) {
      setErro(err.message);
    } finally {
      setEnviando(false);
    }
  };

  const pedirCodigo = async () => {
    if (preview) { setEtapa("codigo"); setCodigo(""); setEspera(ESPERA_REENVIO); return; }
    setEnviando(true); setErro(null);
    try {
      await post("/api/celular-portal/codigo", base);
      setEtapa("codigo"); setCodigo(""); setEspera(ESPERA_REENVIO);
      setTimeout(() => campoCodigo.current?.focus(), 50);
    } catch (err) {
      setErro(err.message);
    } finally {
      setEnviando(false);
    }
  };

  const enviarDados = (e) => {
    e.preventDefault();
    const problema = validarDados();
    if (problema) { setErro(problema); return; }
    setErro(null);
    if (exigeCodigo) pedirCodigo(); else entrar();
  };

  const confirmarCodigo = (e) => {
    e.preventDefault();
    if (codigo.length !== 6) { setErro("Digite os 6 dígitos do código."); return; }
    entrar(codigo);
  };

  const bgStyle = cfg.cor_fundo_1 ? { background: `linear-gradient(135deg, ${cfg.cor_fundo_1}, ${cfg.cor_fundo_2 || cfg.cor_fundo_1})` } : undefined;
  const btnStyle = cfg.cor_botao ? { backgroundColor: cfg.cor_botao } : undefined;
  const classeBotao = `w-full text-white py-3.5 rounded-lg font-semibold shadow-lg transition-all duration-200 disabled:opacity-50 ${!btnStyle ? "portal-btn-sinal" : "hover:opacity-90"}`;
  const campo = "w-full border border-gray-300 rounded-lg px-4 py-3 focus:ring-2 focus:ring-emerald-500 focus:border-transparent transition-all";

  return (
    <div className={`min-h-screen flex items-center justify-center text-white px-4 py-8 ${!bgStyle ? "portal-fundo-sinal" : ""}`} {...atributosPortal(cfg)} style={estiloPortal(cfg, bgStyle)}>
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          {cfg.logo_url ? <img src={cfg.logo_url} alt="Logo" className="max-h-16 mx-auto mb-4" /> : null}
          <h1 className="text-3xl font-bold mb-2">{cfg.titulo || "WiFi Grátis"}</h1>
          <p className="text-emerald-200 text-sm">
            {etapa === "codigo" ? "Enviamos um código para o seu WhatsApp" : (cfg.subtitulo || "Digite seu celular para acessar a internet")}
          </p>
        </div>

        <div className="bg-white text-gray-800 p-8 rounded-2xl shadow-2xl">
          {preview && <div role="note" className="mb-6 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">Pré-visualização: nenhum código é enviado e ninguém é conectado.</div>}
          {mensagem && <div role="status" className="mb-6 p-4 rounded-lg bg-green-50 border border-green-200 text-green-800 text-sm font-medium">{mensagem}</div>}
          {erro && <div role="alert" className="mb-6 p-4 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm font-medium">{erro}</div>}
          {sessaoAtiva && (
            <div className="mb-6">
              <SessaoAtivaAviso dados={sessaoAtiva} mac={ids.mac} mikrotikId={ids.mikrotik_id} modoSenha onCancelar={() => setSessaoAtiva(null)} />
            </div>
          )}

          {etapa === "dados" ? (
            <form onSubmit={enviarDados} className="space-y-5">
              {pedeNome && (
                <div>
                  <label htmlFor="cel-nome" className="block text-sm font-medium text-gray-700 mb-2">Nome *</label>
                  <input id="cel-nome" value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} placeholder="Seu nome" autoComplete="name" className={campo} />
                </div>
              )}
              <div>
                <label htmlFor="cel-tel" className="block text-sm font-medium text-gray-700 mb-2">Celular (com WhatsApp) *</label>
                <input id="cel-tel" type="tel" inputMode="numeric" autoComplete="tel-national" value={form.telefone} onChange={(e) => setForm({ ...form, telefone: mascaraCelular(e.target.value) })} placeholder="(00) 00000-0000" className={campo} />
              </div>
              <label className="flex items-start gap-3 text-sm text-gray-600 cursor-pointer">
                <input type="checkbox" checked={form.aceite} onChange={(e) => setForm({ ...form, aceite: e.target.checked })} className="mt-1 h-4 w-4" />
                <span>{cfg.texto_rodape || "Concordo com os termos de uso da rede WiFi e com o tratamento dos meus dados (LGPD)."}</span>
              </label>
              <button type="submit" disabled={enviando} className={classeBotao} style={btnStyle}>
                {enviando ? "Aguarde..." : (cfg.texto_botao || (exigeCodigo ? "Receber código no WhatsApp" : "Conectar à Internet"))}
              </button>
            </form>
          ) : (
            <form onSubmit={confirmarCodigo} className="space-y-5">
              <p className="text-sm text-gray-600 text-center">Digite o código de 6 dígitos enviado para <strong>{form.telefone}</strong>.</p>
              <input ref={campoCodigo} aria-label="Código de 6 dígitos" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={codigo}
                onChange={(e) => setCodigo(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000"
                className={`${campo} text-center text-2xl tracking-[0.5em] font-mono`} />
              <button type="submit" disabled={enviando || codigo.length !== 6} className={classeBotao} style={btnStyle}>{enviando ? "Conectando..." : "Conectar à Internet"}</button>
              <div className="flex items-center justify-between text-sm">
                <button type="button" onClick={() => { setEtapa("dados"); setErro(null); }} className="text-gray-500 underline cursor-pointer">Trocar número</button>
                <button type="button" disabled={espera > 0 || enviando} onClick={pedirCodigo} className="text-emerald-700 font-medium disabled:text-gray-400 cursor-pointer">
                  {espera > 0 ? `Reenviar em ${espera}s` : "Reenviar código"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
