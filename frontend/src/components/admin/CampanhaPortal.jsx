import { useEffect, useState } from "react";

// Escolha da campanha (imagens/vídeos) que o cliente vê ao abrir o portal. Mesma regra do editor dos outros portais:
// `PUT /api/portais/:id/campanha` (só campanha ativa e com itens) e salva na hora, sem precisar do botão Salvar.
export default function CampanhaPortal({ portalId, atual, token, empresaSlug }) {
  const [campanhas, setCampanhas] = useState([]);
  const [valor, setValor] = useState(atual ? String(atual) : "");
  const [msg, setMsg] = useState(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => { setValor(atual ? String(atual) : ""); }, [atual]);
  useEffect(() => {
    fetch("/api/campanhas", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setCampanhas(Array.isArray(d) ? d : (d.data || [])))
      .catch(() => setMsg({ erro: true, t: "Não foi possível carregar as campanhas." }));
  }, [token]);

  const escolher = async (novo) => {
    setSalvando(true); setMsg(null);
    try {
      const r = await fetch(`/api/portais/${portalId}/campanha`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ campanha_ativa_id: novo === "" ? null : parseInt(novo, 10) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Erro ao salvar a campanha");
      setValor(novo);
      setMsg({ t: novo === "" ? "Campanha removida deste portal." : "Campanha vinculada." });
    } catch (e) { setMsg({ erro: true, t: e.message }); }
    setSalvando(false);
  };

  return (
    <fieldset className="rounded-lg border border-gray-800 p-3 space-y-2">
      <legend className="px-1 text-sm font-semibold text-white">Campanha (imagens e vídeos)</legend>
      <p className="text-xs text-gray-500">Mostrada ao cliente antes deste portal. Só aparecem campanhas ativas e com ao menos um item. A escolha é salva na hora.</p>
      <select value={valor} disabled={salvando} aria-label="Campanha" onChange={(e) => escolher(e.target.value)}
        className="w-full bg-[#0d1117] border border-gray-700 text-white text-sm rounded-lg px-3 py-2">
        <option value="">— Nenhuma —</option>
        {campanhas.map((c) => (
          <option key={c.id} value={String(c.id)}>{c.nome} ({c.total_itens} {c.total_itens === 1 ? "item" : "itens"})</option>
        ))}
      </select>
      {msg && <p role="alert" className={`text-xs ${msg.erro ? "text-red-400" : "text-green-500"}`}>{msg.t}</p>}
      {empresaSlug && <a href={`/admin/${empresaSlug}/campanhas`} className="text-xs text-blue-400">Gerenciar campanhas →</a>}
    </fieldset>
  );
}
