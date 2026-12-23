// Fundo da tela escolhido pela empresa (padrão = fundo escuro do sistema). Imagem só se for do upload do próprio sistema.
export function estiloFundo(cfg) {
  const t = cfg && cfg.fundo_tipo;
  if (t === "cor" && cfg.fundo_cor1) return { background: cfg.fundo_cor1 };
  if (t === "degrade" && cfg.fundo_cor1) return { background: `linear-gradient(135deg, ${cfg.fundo_cor1}, ${cfg.fundo_cor2 || cfg.fundo_cor1})` };
  if (t === "imagem" && typeof cfg.fundo_imagem === "string" && cfg.fundo_imagem.startsWith("/uploads/logos/")) {
    const a = Math.min(Math.max(Number(cfg.fundo_escurecer) || 0, 0), 70) / 100;
    return { backgroundImage: `linear-gradient(rgba(0,0,0,${a}), rgba(0,0,0,${a})), url("${cfg.fundo_imagem}")`, backgroundSize: "cover", backgroundPosition: "center", backgroundRepeat: "no-repeat" };
  }
  return undefined;
}
