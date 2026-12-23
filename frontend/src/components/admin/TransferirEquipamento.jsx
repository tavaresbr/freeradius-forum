import { useEffect, useState } from "react";

// Modal do dono da plataforma: move um equipamento para outra empresa cadastrada (POST /api/mikrotiks/:id/transferir).
export default function TransferirEquipamento({ equipamento, empresaAtualId, token, onFechar, onConcluido }) {
  const [empresas, setEmpresas] = useState([]);
  const [destino, setDestino] = useState("");
  const [busca, setBusca] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState(null);
  const [resultado, setResultado] = useState(null);

  useEffect(() => {
    fetch("/api/empresas", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setEmpresas((Array.isArray(d) ? d : d.data || []).filter((e) => Number(e.id) !== Number(empresaAtualId) && Number(e.ativo) === 1)))
      .catch(() => setErro("Não foi possível carregar as empresas."));
  }, [token, empresaAtualId]);

  const lista = empresas.filter((e) => `${e.nome} ${e.slug}`.toLowerCase().includes(busca.trim().toLowerCase()));
  const escolhida = empresas.find((e) => String(e.id) === String(destino));

  const transferir = async () => {
    if (!escolhida) return;
    if (!confirm(`Transferir "${equipamento.nome}" para ${escolhida.nome}? A empresa atual deixa de ver este equipamento.`)) return;
    setEnviando(true); setErro(null);
    try {
      const r = await fetch(`/api/mikrotiks/${equipamento.id}/transferir`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ empresa_destino_id: Number(destino) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Erro ao transferir");
      setResultado(d);
    } catch (e) { setErro(e.message); }
    setEnviando(false);
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="bg-[#1a1d27] border border-gray-700 rounded-xl p-5 w-full max-w-lg space-y-3">
        <h2 className="text-lg font-semibold text-white">Transferir equipamento</h2>
        {resultado ? (
          <>
            <p className="text-sm text-green-500">“{equipamento.nome}” agora pertence a {resultado.empresa_destino}.</p>
            <ul className="text-xs text-gray-400 list-disc pl-5 space-y-1">
              <li>O portal do equipamento foi desligado: escolha um portal da nova empresa em Editar.</li>
              <li>Planos que estavam presos a ele ficaram sem equipamento na empresa antiga ({resultado.planos_desvinculados}).</li>
              <li>Vouchers disponíveis deste equipamento foram cancelados ({resultado.vouchers_cancelados}).</li>
              <li>{resultado.peer_vpn_movido ? "O peer da VPN foi movido junto." : "Nenhum peer da VPN foi movido (o IP não é de um peer da empresa antiga)."}</li>
            </ul>
            <div className="flex justify-end"><button onClick={onConcluido} className="bg-blue-600 text-white px-4 py-2 rounded text-sm">Fechar</button></div>
          </>
        ) : (
          <>
            <p className="text-sm text-gray-400">Equipamento: <b className="text-white">{equipamento.nome}</b>. Escolha a empresa que vai receber.</p>
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar empresa" aria-label="Buscar empresa"
              className="w-full bg-[#0d1117] border border-gray-700 text-white text-sm rounded-lg px-3 py-2" />
            <select size={6} value={destino} onChange={(e) => setDestino(e.target.value)} aria-label="Empresa de destino"
              className="w-full bg-[#0d1117] border border-gray-700 text-white text-sm rounded-lg px-2 py-1">
              {lista.map((e) => <option key={e.id} value={e.id}>{e.nome} ({e.slug})</option>)}
            </select>
            <p className="text-xs text-gray-500">Vale o limite de equipamentos do plano da empresa de destino. Clientes, pagamentos e logs continuam na empresa antiga.</p>
            {erro && <p role="alert" className="text-xs text-red-400">{erro}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={onFechar} className="border border-gray-700 text-gray-300 px-4 py-2 rounded text-sm">Cancelar</button>
              <button onClick={transferir} disabled={!escolhida || enviando} className="bg-amber-600 text-white px-4 py-2 rounded text-sm disabled:opacity-50">{enviando ? "Transferindo..." : "Transferir"}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
