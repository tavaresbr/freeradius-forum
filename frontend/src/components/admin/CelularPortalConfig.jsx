import { useEffect, useState } from "react";

// Configuração do portal "Cadastro por celular" (título, texto do botão, código por WhatsApp, pedir nome).
export default function CelularPortalConfig({ portal, token, onClose, onSalvo }) {
  const [cfg, setCfg] = useState({ titulo: "", subtitulo: "", texto_botao: "", exigir_codigo: true, pedir_nome: true });
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");

  useEffect(() => {
    let bruto = {};
    try { bruto = JSON.parse(portal.configuracoes || "{}"); } catch (e) { /* padrão */ }
    setCfg((c) => ({ ...c, ...bruto, exigir_codigo: bruto.exigir_codigo !== false, pedir_nome: bruto.pedir_nome !== false }));
  }, [portal]);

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
