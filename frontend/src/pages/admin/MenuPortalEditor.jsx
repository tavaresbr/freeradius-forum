import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import AdminLayout from "../../components/admin/AdminLayout";
import CampanhaPortal from "../../components/admin/CampanhaPortal";
import MenuPortalTela, { ROTULOS_ICONE } from "../../components/public/MenuPortalTela";

const VAZIO = { titulo: "Bem-vindo!", subtitulo: "", texto_rodape: "", cor_fundo_1: "#0F2533", cor_fundo_2: "#0B6BFF", fundo_tipo: "padrao", fundo_cor1: "#0F2533", fundo_escurecer: 30, fundo_imagem: "", botoes: [] };
const campo = "w-full bg-[#0d1117] border border-gray-700 text-white rounded-lg px-3 py-2 text-sm";

// Editor do portal "Menu de portais": título, cores e a lista de botões (cada um leva a outro portal da empresa).
export default function MenuPortalEditor() {
  const { empresaSlug, id } = useParams();
  const navigate = useNavigate();
  const token = localStorage.getItem("admin_token");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const [portal, setPortal] = useState(null);
  const [destinos, setDestinos] = useState([]);
  const [cfg, setCfg] = useState(VAZIO);
  const [msg, setMsg] = useState(null);
  const [salvando, setSalvando] = useState(false);
  const [tentou, setTentou] = useState(false);
  const [logo, setLogo] = useState("");
  const [enviandoImg, setEnviandoImg] = useState("");
  const inputLogo = useRef(null);
  const inputFundo = useRef(null);

  useEffect(() => {
    fetch("/api/portais", { headers }).then((r) => r.json()).then((lista) => {
      const p = lista.find((x) => String(x.id) === String(id));
      if (!p || p.tipo !== "menu") { navigate(`/admin/${empresaSlug}/portais`); return; }
      setPortal(p);
      setLogo(p.logo_url || "");
      setDestinos(lista.filter((x) => x.tipo !== "menu" && x.url_redirect));
      let salvo = {};
      try { salvo = JSON.parse(p.configuracoes || "{}"); } catch { /* vazio */ }
      setCfg({ ...VAZIO, ...salvo, botoes: Array.isArray(salvo.botoes) ? salvo.botoes : [] });
    }).catch(() => setMsg({ erro: true, t: "Erro ao carregar o portal." }));
  }, [id]);

  // Logo e imagem de fundo são enviadas na hora (o resto só vale ao clicar em Salvar).
  const enviarImagem = async (tipo, arquivo) => {
    if (!arquivo) return;
    if (arquivo.size > 2 * 1024 * 1024) { setMsg({ erro: true, t: "A imagem tem mais de 2 MB. Use uma menor (o portal abre no celular do cliente)." }); return; }
    setEnviandoImg(tipo); setMsg(null);
    try {
      const corpo = new FormData();
      corpo.append(tipo === "logo" ? "logo" : "fundo", arquivo);
      const r = await fetch(`/api/portais/${id}/${tipo}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: corpo });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Erro ao enviar a imagem");
      if (tipo === "logo") setLogo(d.logo_url); else setCfg((c) => ({ ...c, fundo_imagem: d.fundo_imagem, fundo_tipo: "imagem" }));
    } catch (e) { setMsg({ erro: true, t: e.message }); }
    setEnviandoImg("");
  };
  const removerImagem = async (tipo) => {
    setEnviandoImg(tipo); setMsg(null);
    try {
      const r = await fetch(`/api/portais/${id}/${tipo}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error("Erro ao remover a imagem");
      if (tipo === "logo") setLogo(""); else setCfg((c) => ({ ...c, fundo_imagem: "", fundo_tipo: c.fundo_tipo === "imagem" ? "padrao" : c.fundo_tipo }));
    } catch (e) { setMsg({ erro: true, t: e.message }); }
    setEnviandoImg("");
  };

  const setBotao = (i, patch) => setCfg((c) => ({ ...c, botoes: c.botoes.map((b, j) => (j === i ? { ...b, ...patch } : b)) }));
  const mover = (i, d) => setCfg((c) => {
    const j = i + d; if (j < 0 || j >= c.botoes.length) return c;
    const l = [...c.botoes]; [l[i], l[j]] = [l[j], l[i]]; return { ...c, botoes: l };
  });
  const adicionar = () => setCfg((c) => ({ ...c, botoes: [...c.botoes, { rotulo: "", descricao: "", icone: "estrela", cor: "#0B6BFF", ativo: true, portal_destino_id: "" }] }));
  const remover = (i) => setCfg((c) => ({ ...c, botoes: c.botoes.filter((_, j) => j !== i) }));

  // Escolher o destino já preenche o texto do botão com o nome do portal (se estiver vazio ou ainda com o nome do destino anterior).
  const escolherDestino = (i, destinoId) => {
    const b = cfg.botoes[i];
    const antigo = destinos.find((d) => String(d.id) === String(b.portal_destino_id))?.nome;
    const novo = destinos.find((d) => String(d.id) === String(destinoId))?.nome || "";
    const rotulo = !b.rotulo.trim() || b.rotulo === antigo ? novo : b.rotulo;
    setBotao(i, { portal_destino_id: destinoId, rotulo });
  };

  const salvar = async () => {
    setMsg(null);
    const faltaTexto = cfg.botoes.findIndex((b) => !String(b.rotulo || "").trim());
    const faltaDestino = cfg.botoes.findIndex((b) => !b.portal_destino_id);
    if (faltaDestino >= 0 || faltaTexto >= 0) {
      setTentou(true);
      setMsg({ erro: true, t: faltaDestino >= 0 ? `Escolha o portal de destino do botão ${faltaDestino + 1}.` : `Preencha o texto do botão ${faltaTexto + 1}.` });
      return;
    }
    setSalvando(true);
    try {
      const r = await fetch(`/api/portais/${id}`, { method: "PUT", headers, body: JSON.stringify({ nome: portal.nome, configuracoes: cfg }) });
      const d = await r.json().catch(() => ({}));
      setMsg(r.ok ? { t: "Menu salvo." } : { erro: true, t: d.message || d.error || "Erro ao salvar." });
    } catch { setMsg({ erro: true, t: "Erro de conexão." }); }
    setSalvando(false);
  };

  if (!portal) return <AdminLayout><p className="text-gray-500">Carregando…</p></AdminLayout>;
  const nomeDestino = (pid) => destinos.find((d) => String(d.id) === String(pid))?.nome;
  const previa = cfg.botoes.filter((b) => b.ativo !== false && b.rotulo && b.portal_destino_id).map((b) => ({ ...b, descricao: b.descricao }));

  return (
    <AdminLayout>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <button type="button" onClick={() => navigate(`/admin/${empresaSlug}/portais`)} className="text-sm text-gray-500 hover:text-gray-300 cursor-pointer">&larr; Portais</button>
          <h1 className="text-2xl font-bold text-white">Menu de portais · {portal.nome}</h1>
          <p className="text-sm text-gray-500">Cada botão leva o cliente a outro portal da empresa. Para usar, escolha este portal no equipamento.</p>
        </div>
        <button type="button" onClick={salvar} disabled={salvando} className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-500 text-sm disabled:opacity-50 cursor-pointer">{salvando ? "Salvando…" : "Salvar"}</button>
      </div>
      {msg && <p role="alert" className={`mb-4 text-sm ${msg.erro ? "text-red-400" : "text-green-500"}`}>{msg.t}</p>}

      <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]">
        <div className="bg-[#1a1d27] border border-gray-800 rounded-xl p-5 space-y-4">
          <label className="block text-sm text-gray-400">Título da tela<input value={cfg.titulo} maxLength={120} onChange={(e) => setCfg({ ...cfg, titulo: e.target.value })} className={`${campo} mt-1`} /></label>
          <label className="block text-sm text-gray-400">Subtítulo (opcional)<input value={cfg.subtitulo} maxLength={200} onChange={(e) => setCfg({ ...cfg, subtitulo: e.target.value })} className={`${campo} mt-1`} /></label>
          <fieldset className="rounded-lg border border-gray-800 p-3 space-y-3">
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

          <fieldset className="rounded-lg border border-gray-800 p-3 space-y-3">
            <legend className="px-1 text-sm font-semibold text-white">Fundo da tela</legend>
            <div className="grid grid-cols-3 gap-2">
              {[["padrao", "Degradê"], ["cor", "Cor"], ["imagem", "Imagem"]].map(([k, t]) => (
                <button key={k} type="button" aria-pressed={cfg.fundo_tipo === k} onClick={() => setCfg({ ...cfg, fundo_tipo: k })}
                  style={cfg.fundo_tipo === k ? { color: "#0B6BFF" } : undefined}
                  className={`rounded-lg border px-2 py-2 text-xs font-semibold cursor-pointer ${cfg.fundo_tipo === k ? "border-blue-500 bg-blue-500/10" : "border-gray-700 text-gray-400"}`}>{t}</button>
              ))}
            </div>
            {cfg.fundo_tipo === "padrao" && (
              <div className="flex gap-4">
                <label className="text-sm text-gray-400">Início<input type="color" value={cfg.cor_fundo_1} onChange={(e) => setCfg({ ...cfg, cor_fundo_1: e.target.value })} className="block mt-1 h-9 w-16 bg-transparent" /></label>
                <label className="text-sm text-gray-400">Fim<input type="color" value={cfg.cor_fundo_2} onChange={(e) => setCfg({ ...cfg, cor_fundo_2: e.target.value })} className="block mt-1 h-9 w-16 bg-transparent" /></label>
              </div>
            )}
            {cfg.fundo_tipo === "cor" && (
              <label className="text-sm text-gray-400">Cor<input type="color" value={cfg.fundo_cor1} onChange={(e) => setCfg({ ...cfg, fundo_cor1: e.target.value })} className="block mt-1 h-9 w-16 bg-transparent" /></label>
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
                <p className="text-xs text-gray-500">JPG, PNG ou WEBP de até 2 MB. Prefira uma imagem leve: o portal abre no celular do cliente. Título, cores e escurecimento só valem depois de Salvar.</p>
              </div>
            )}
          </fieldset>
          <CampanhaPortal portalId={id} atual={portal.campanha_ativa_id} token={token} empresaSlug={empresaSlug} />

          <label className="block text-sm text-gray-400">Rodapé (opcional)<input value={cfg.texto_rodape} maxLength={300} onChange={(e) => setCfg({ ...cfg, texto_rodape: e.target.value })} className={`${campo} mt-1`} /></label>

          <div>
            <h2 className="text-sm font-semibold text-white mb-2">Botões ({cfg.botoes.length}/8)</h2>
            {destinos.length === 0 && <p className="text-xs text-yellow-500 mb-2">Nenhum outro portal com endereço para usar como destino.</p>}
            <div className="space-y-3">
              {cfg.botoes.map((b, i) => (
                <div key={i} className="border border-gray-800 rounded-lg p-3 space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <input value={b.rotulo} maxLength={60} required placeholder="Texto do botão *" aria-label="Texto do botão" onChange={(e) => setBotao(i, { rotulo: e.target.value })} className={`${campo} flex-1 basis-40 ${tentou && !b.rotulo.trim() ? "!border-red-500" : ""}`} />
                    <select value={b.portal_destino_id} required aria-label="Portal de destino" onChange={(e) => escolherDestino(i, e.target.value)} className={`${campo} flex-1 basis-40 ${tentou && !b.portal_destino_id ? "!border-red-500" : ""}`}>
                      <option value="">Leva para… (escolha)</option>
                      {destinos.map((d) => <option key={d.id} value={d.id}>{d.nome}</option>)}
                    </select>
                  </div>
                  <input value={b.descricao || ""} maxLength={100} placeholder="Texto de apoio (opcional)" aria-label="Texto de apoio" onChange={(e) => setBotao(i, { descricao: e.target.value })} className={campo} />
                  <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400">
                    <select value={b.icone} aria-label="Ícone" onChange={(e) => setBotao(i, { icone: e.target.value })} className={`${campo} !w-auto`}>
                      {Object.entries(ROTULOS_ICONE).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                    </select>
                    <input type="color" value={b.cor} aria-label="Cor" onChange={(e) => setBotao(i, { cor: e.target.value })} className="h-8 w-12 bg-transparent" />
                    <label className="flex items-center gap-1"><input type="checkbox" checked={b.ativo !== false} onChange={(e) => setBotao(i, { ativo: e.target.checked })} /> Ligado</label>
                    <span className="ml-auto flex gap-2">
                      <button type="button" onClick={() => mover(i, -1)} disabled={i === 0} aria-label="Subir" className="px-2 py-1 border border-gray-700 rounded disabled:opacity-30 cursor-pointer">↑</button>
                      <button type="button" onClick={() => mover(i, 1)} disabled={i === cfg.botoes.length - 1} aria-label="Descer" className="px-2 py-1 border border-gray-700 rounded disabled:opacity-30 cursor-pointer">↓</button>
                      <button type="button" onClick={() => remover(i)} className="px-2 py-1 text-red-400 cursor-pointer">Remover</button>
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <button type="button" onClick={adicionar} disabled={cfg.botoes.length >= 8} className="mt-3 text-sm text-blue-400 font-semibold disabled:opacity-40 cursor-pointer">+ Adicionar botão</button>
          </div>
        </div>

        <div className="bg-[#1a1d27] border border-gray-800 rounded-xl p-5">
          <h2 className="text-sm font-semibold text-white mb-3 text-center">Prévia no celular</h2>
          <div className="mx-auto w-[280px] rounded-[26px] overflow-hidden border-4 border-gray-700">
            <MenuPortalTela cfg={{ ...cfg, logo_url: logo }} botoes={previa} compacto />
          </div>
          {previa.length < cfg.botoes.length && <p className="text-xs text-gray-500 text-center mt-3">Botões sem texto, sem destino ou desligados não aparecem.</p>}
          {cfg.botoes.some((b) => b.portal_destino_id) && <p className="text-xs text-gray-500 text-center mt-2">Destinos: {cfg.botoes.map((b) => nomeDestino(b.portal_destino_id)).filter(Boolean).join(", ")}</p>}
        </div>
      </div>
    </AdminLayout>
  );
}
