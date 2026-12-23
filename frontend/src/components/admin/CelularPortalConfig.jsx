import { useEffect, useRef, useState } from "react";
import CampanhaPortal from "./CampanhaPortal";
import { estiloFundo } from "../../utils/estiloFundoCelular";

// Configuração do portal "Cadastro por celular" (título, texto do botão, código por WhatsApp, pedir nome).
export default function CelularPortalConfig({ portal, token, onClose, onSalvo }) {
  const [cfg, setCfg] = useState({ titulo: "", subtitulo: "", texto_botao: "", exigir_codigo: true, pedir_nome: true, fundo_tipo: "padrao", fundo_cor1: "#0F2533", fundo_cor2: "#0B6BFF", fundo_escurecer: 30, fundo_imagem: "" });
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [logo, setLogo] = useState(portal.logo_url || "");
  const [enviandoImg, setEnviandoImg] = useState("");
  const inputLogo = useRef(null);
  const inputFundo = useRef(null);

  useEffect(() => {
    let bruto = {};
    try { bruto = JSON.parse(portal.configuracoes || "{}"); } catch (e) { /* padrão */ }
    setCfg((c) => ({ ...c, ...bruto, exigir_codigo: bruto.exigir_codigo !== false, pedir_nome: bruto.pedir_nome !== false }));
  }, [portal]);

  // Logo e imagem de fundo são enviadas na hora (o resto só vale ao clicar em Salvar).
  const enviarImagem = async (tipo, arquivo) => {
    if (!arquivo) return;
    if (arquivo.size > 2 * 1024 * 1024) { setErro("A imagem tem mais de 2 MB. Use uma menor (o portal abre no celular do cliente)."); return; }
    setEnviandoImg(tipo); setErro("");
    try {
      const corpo = new FormData();
      corpo.append(tipo === "logo" ? "logo" : "fundo", arquivo);
      const res = await fetch(`/api/portais/${portal.id}/${tipo}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: corpo });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Erro ao enviar a imagem");
      if (tipo === "logo") setLogo(data.logo_url); else setCfg((c) => ({ ...c, fundo_imagem: data.fundo_imagem, fundo_tipo: "imagem" }));
    } catch (err) {
      setErro(err.message);
    } finally {
      setEnviandoImg("");
    }
  };
  const removerImagem = async (tipo) => {
    setEnviandoImg(tipo); setErro("");
    try {
      const res = await fetch(`/api/portais/${portal.id}/${tipo}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error("Erro ao remover a imagem");
      if (tipo === "logo") setLogo(""); else setCfg((c) => ({ ...c, fundo_imagem: "", fundo_tipo: c.fundo_tipo === "imagem" ? "padrao" : c.fundo_tipo }));
    } catch (err) {
      setErro(err.message);
    } finally {
      setEnviandoImg("");
    }
  };

  const salvar = async (e) => {
    e.preventDefault();
    setSalvando(true); setErro("");
    try {
      const res = await fetch(`/api/portais/${portal.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ configuracoes: cfg }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Erro ao salvar");
      onSalvo();
    } catch (err) {
      setErro(err.message);
    } finally {
      setSalvando(false);
    }
  };

  const entrada = "mt-1 w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm";
  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
      <form onSubmit={salvar} className="bg-[#1a1d27] border border-gray-800 rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto space-y-3">
        <h2 className="text-lg font-bold text-white">Cadastro por celular: {portal.nome}</h2>
        <label className="block text-sm text-gray-400">Título<input value={cfg.titulo} onChange={(e) => setCfg({ ...cfg, titulo: e.target.value })} placeholder="WiFi Grátis" maxLength={80} className={entrada} /></label>
        <label className="block text-sm text-gray-400">Subtítulo<input value={cfg.subtitulo} onChange={(e) => setCfg({ ...cfg, subtitulo: e.target.value })} placeholder="Digite seu celular para acessar a internet" maxLength={160} className={entrada} /></label>
        <label className="block text-sm text-gray-400">Texto do botão<input value={cfg.texto_botao} onChange={(e) => setCfg({ ...cfg, texto_botao: e.target.value })} placeholder="(padrão)" maxLength={30} className={entrada} /></label>

        <fieldset className="rounded-lg border border-gray-700 p-3 space-y-3">
          <legend className="px-1 text-sm font-semibold text-white">Logomarca</legend>
          <div className="flex items-center gap-3">
            {logo ? <img src={logo} alt="Logomarca atual" className="h-12 max-w-[8rem] object-contain rounded bg-white/90 p-1" /> : <span className="text-xs text-gray-500">Nenhuma (a tela fica sem logomarca)</span>}
            <div className="ml-auto flex gap-2">
              <button type="button" disabled={!!enviandoImg} onClick={() => inputLogo.current?.click()} className="px-3 py-1.5 text-xs border border-blue-700 text-blue-300 rounded hover:bg-blue-900/20 cursor-pointer disabled:opacity-50">{enviandoImg === "logo" ? "Enviando..." : logo ? "Trocar" : "Enviar logo"}</button>
              {logo && <button type="button" disabled={!!enviandoImg} onClick={() => removerImagem("logo")} className="px-3 py-1.5 text-xs border border-red-800 text-red-400 rounded hover:bg-red-900/20 cursor-pointer disabled:opacity-50">Remover</button>}
            </div>
            <input ref={inputLogo} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => { enviarImagem("logo", e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        </fieldset>

        <fieldset className="rounded-lg border border-gray-700 p-3 space-y-3">
          <legend className="px-1 text-sm font-semibold text-white">Fundo da tela</legend>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[["padrao", "Padrão"], ["cor", "Cor"], ["degrade", "Degradê"], ["imagem", "Imagem"]].map(([k, t]) => (
              <button key={k} type="button" aria-pressed={cfg.fundo_tipo === k} onClick={() => setCfg({ ...cfg, fundo_tipo: k })}
                style={cfg.fundo_tipo === k ? { color: "#0B6BFF" } : undefined}
                className={`rounded-lg border px-2 py-2 text-xs font-semibold cursor-pointer ${cfg.fundo_tipo === k ? "border-blue-500 bg-blue-500/10" : "border-gray-700 text-gray-400"}`}>{t}</button>
            ))}
          </div>
          {(cfg.fundo_tipo === "cor" || cfg.fundo_tipo === "degrade") && (
            <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
              <label className="flex items-center gap-2">{cfg.fundo_tipo === "degrade" ? "Cor 1" : "Cor"}<input type="color" value={cfg.fundo_cor1} onChange={(e) => setCfg({ ...cfg, fundo_cor1: e.target.value })} className="h-8 w-12 bg-transparent cursor-pointer" /></label>
              {cfg.fundo_tipo === "degrade" && <label className="flex items-center gap-2">Cor 2<input type="color" value={cfg.fundo_cor2} onChange={(e) => setCfg({ ...cfg, fundo_cor2: e.target.value })} className="h-8 w-12 bg-transparent cursor-pointer" /></label>}
            </div>
          )}
          {cfg.fundo_tipo === "imagem" && (
            <div className="space-y-2">
              <div className="flex gap-2">
                <button type="button" disabled={!!enviandoImg} onClick={() => inputFundo.current?.click()} className="px-3 py-1.5 text-xs border border-blue-700 text-blue-300 rounded hover:bg-blue-900/20 cursor-pointer disabled:opacity-50">{enviandoImg === "fundo" ? "Enviando..." : cfg.fundo_imagem ? "Trocar imagem" : "Enviar imagem"}</button>
                {cfg.fundo_imagem && <button type="button" disabled={!!enviandoImg} onClick={() => removerImagem("fundo")} className="px-3 py-1.5 text-xs border border-red-800 text-red-400 rounded hover:bg-red-900/20 cursor-pointer disabled:opacity-50">Remover imagem</button>}
              </div>
              <input ref={inputFundo} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => { enviarImagem("fundo", e.target.files?.[0]); e.target.value = ""; }} />
              <label className="block text-xs text-gray-400">Escurecer a imagem: {cfg.fundo_escurecer}%
                <input type="range" min={0} max={70} step={5} value={cfg.fundo_escurecer} onChange={(e) => setCfg({ ...cfg, fundo_escurecer: Number(e.target.value) })} className="w-full" />
              </label>
              <p className="text-xs text-gray-500">JPG, PNG ou WEBP de até 2 MB. Prefira uma imagem leve: o portal abre no celular do cliente, na rede da própria empresa. Escurecer ajuda a ler o título.</p>
            </div>
          )}
          <div aria-label="Prévia do fundo" className="h-20 rounded-lg border border-gray-700 flex items-center justify-center text-white text-sm font-bold portal-fundo-sinal" style={estiloFundo(cfg)}>
            {logo ? <img src={logo} alt="" className="max-h-12" /> : (cfg.titulo || "WiFi Grátis")}
          </div>
        </fieldset>

        <CampanhaPortal portalId={portal.id} atual={portal.campanha_ativa_id} token={token} />

        <label className="flex items-start gap-3 rounded-lg border border-gray-700 p-3 cursor-pointer">
          <input type="checkbox" checked={cfg.exigir_codigo} onChange={(e) => setCfg({ ...cfg, exigir_codigo: e.target.checked })} className="mt-1 h-4 w-4" />
          <span>
            <span className="block text-sm font-semibold text-white">Confirmar o celular com código no WhatsApp</span>
            <span className="block text-xs text-gray-500 mt-1">
              Ligado: o cliente recebe um código de 6 dígitos no WhatsApp da empresa e só conecta depois de digitá-lo (prova que o número é dele). Precisa do WhatsApp da empresa conectado e do recurso WhatsApp no plano.
              Desligado: libera na hora, sem confirmar o número.
            </span>
          </span>
        </label>
        <label className="flex items-center gap-3 text-sm text-gray-300 cursor-pointer">
          <input type="checkbox" checked={cfg.pedir_nome} onChange={(e) => setCfg({ ...cfg, pedir_nome: e.target.checked })} className="h-4 w-4" />
          Pedir o nome do cliente
        </label>

        {erro && <p role="alert" className="text-sm text-red-400">{erro}</p>}
        <div className="flex gap-3 pt-2">
          <button type="submit" disabled={salvando} className="flex-1 bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-500 text-sm cursor-pointer disabled:opacity-50">{salvando ? "Salvando..." : "Salvar"}</button>
          <button type="button" onClick={onClose} className="flex-1 bg-gray-700 text-gray-300 py-2 rounded-lg hover:bg-gray-600 text-sm cursor-pointer">Cancelar</button>
        </div>
      </form>
    </div>
  );
}
