import { useMemo, useState } from "react";

const norm = (v) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// Filtro padrão das listas do painel: busca por texto + selects (valores tirados da própria lista).
// Uso: const { lista, barra } = useFiltroLista(itens, { campos: (i) => [i.nome], selects: [{ key: "status", label: "Status", get: (i) => i.ativo ? "Ativo" : "Inativo" }] });
// Renderize {barra} acima da lista e use `lista` no lugar de `itens`.
export default function useFiltroLista(itens, { campos, selects = [], placeholder = "Buscar…", extra = null } = {}) {
  const [busca, setBusca] = useState("");
  const [valores, setValores] = useState({});
  const base = Array.isArray(itens) ? itens : [];

  const opcoes = useMemo(() => Object.fromEntries(selects.map((s) => [
    s.key,
    s.opcoes || [...new Set(base.map((i) => s.get(i)).filter((v) => v !== "" && v != null))].sort((a, b) => String(a).localeCompare(String(b), "pt-BR", { numeric: true })),
  ])), [base, selects.map((s) => s.key).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  const lista = useMemo(() => {
    const q = norm(busca).trim();
    return base.filter((i) => {
      if (q && !campos(i).some((c) => norm(c).includes(q))) return false;
      return selects.every((s) => !valores[s.key] || String(s.get(i)) === valores[s.key]);
    });
  }, [base, busca, valores]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtrando = !!busca || Object.values(valores).some(Boolean);
  const limpar = () => { setBusca(""); setValores({}); };
  const cls = "bg-[#1a1d27] border border-gray-800 text-gray-300 rounded-lg px-3 py-2 text-sm";

  const barra = base.length === 0 ? null : (
    <div className="mb-4 print:hidden">
      <div className="flex flex-wrap items-center gap-2">
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder={placeholder} aria-label="Buscar" className={`${cls} min-w-0 flex-1 basis-56`} />
        {selects.map((s) => (
          <select key={s.key} value={valores[s.key] || ""} onChange={(e) => setValores((v) => ({ ...v, [s.key]: e.target.value }))} aria-label={s.label} className={cls}>
            <option value="">{s.label}: todos</option>
            {opcoes[s.key].map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ))}
        {extra}
        {filtrando && <button type="button" onClick={limpar} className="text-xs text-gray-500 underline cursor-pointer">Limpar filtros</button>}
        <span className="text-xs text-gray-500 ml-auto">{lista.length} de {base.length}</span>
      </div>
      {filtrando && lista.length === 0 && <p className="text-gray-500 text-sm text-center py-6">Nada encontrado com esses filtros.</p>}
    </div>
  );

  return { lista, barra, filtrando };
}
