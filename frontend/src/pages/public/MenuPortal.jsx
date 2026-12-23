import { useEffect, useState } from "react";
import MenuPortalTela from "../../components/public/MenuPortalTela";
import { urlSegura } from "../../utils/urlSegura";

// Portal "Menu de portais": mostra os botões e leva o cliente ao portal escolhido, mantendo mac/ip/equipamento
// e informando o portal de destino (portal_id) para ele carregar as próprias configurações.
export default function MenuPortal() {
  const [cfg, setCfg] = useState(null);
  const [erro, setErro] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const pid = p.get("pid");
    const emp = p.get("empresa_id");
    if (!pid || !emp) { setErro(true); return; }
    fetch(`/api/portal-menu/${encodeURIComponent(pid)}?empresa_id=${encodeURIComponent(emp)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setCfg)
      .catch(() => setErro(true));
  }, []);

  const escolher = (b) => {
    const destino = urlSegura(b.url);
    if (!destino) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("pid");
    params.set("portal_id", b.portal_id);
    const [base, queryDestino] = destino.split("?");
    const final = new URLSearchParams(queryDestino || "");
    params.forEach((v, k) => final.set(k, v));
    window.location.href = `${base}?${final.toString()}`;
  };

  if (erro) return <div style={{ padding: 24, fontFamily: "system-ui" }}>Portal indisponível no momento.</div>;
  if (!cfg) return <div style={{ padding: 24, fontFamily: "system-ui" }}>Carregando…</div>;
  return <MenuPortalTela cfg={cfg} botoes={cfg.botoes || []} onEscolher={escolher} />;
}
