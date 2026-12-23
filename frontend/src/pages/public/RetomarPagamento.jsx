import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";

// Volta do acesso gratis do PIX: a pagina de status do hotspot manda o cliente para ca. Pergunta ao servidor qual e'
// o PIX recente deste aparelho e leva de volta a tela de pagamento; sem PIX, segue para o inicio do portal.
export default function RetomarPagamento() {
  const [params] = useSearchParams();
  useEffect(() => {
    const mac = params.get("mac") || "";
    const ip = params.get("ip") || "";
    const mikrotikId = params.get("mikrotik_id") || "";
    const inicio = mikrotikId
      ? `/hotspot/redirect/${encodeURIComponent(mikrotikId)}?mac=${encodeURIComponent(mac)}&ip=${encodeURIComponent(ip)}`
      : "/";
    const q = new URLSearchParams({ mac, mikrotik_id: mikrotikId });
    fetch(`/api/pagamentos/retomar?${q.toString()}`)
      .then((r) => r.json())
      .then((d) => {
        const caminho = d && typeof d.caminho === "string" && d.caminho.startsWith("/pagamento/") ? d.caminho : null;
        window.location.replace(caminho || inicio);
      })
      .catch(() => window.location.replace(inicio));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="min-h-screen bg-gray-100 flex items-center justify-center px-4">
      <p className="text-gray-600">Voltando ao seu pagamento...</p>
    </div>
  );
}
