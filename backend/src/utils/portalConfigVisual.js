// Validacao da configuracao visual do portal (Editor Visual): so cores hex, textos
// com tamanho limitado e JSON total limitado. Nada aqui vira HTML no servidor.
const CAMPOS_COR = ['cor_fundo_1', 'cor_fundo_2', 'cor_botao'];
const MAX_JSON = 200 * 1024; // 200 KB
const MAX_TEXTO = 2000;

const HEX = /^#[0-9a-fA-F]{6}$/;

function validarConfigVisual(cfg) {
  if (cfg === null || cfg === undefined) return { ok: true, config: cfg };
  if (typeof cfg !== 'object' || Array.isArray(cfg)) {
    return { ok: false, erro: 'Configuração visual inválida' };
  }
  for (const campo of CAMPOS_COR) {
    if (cfg[campo] !== undefined && cfg[campo] !== '' && !HEX.test(String(cfg[campo]))) {
      return { ok: false, erro: `Cor inválida em ${campo} (use o formato #RRGGBB)` };
    }
  }
  const limpo = { ...cfg };
  for (const [k, v] of Object.entries(limpo)) {
    if (typeof v === 'string' && v.length > MAX_TEXTO && k !== 'campos') {
      return { ok: false, erro: `Texto muito longo em ${k} (máximo ${MAX_TEXTO} caracteres)` };
    }
  }
  let tamanho;
  try { tamanho = Buffer.byteLength(JSON.stringify(limpo), 'utf8'); } catch (e) { return { ok: false, erro: 'Configuração visual inválida' }; }
  if (tamanho > MAX_JSON) return { ok: false, erro: 'Configuração visual muito grande' };
  return { ok: true, config: limpo };
}

function corValida(v) {
  return typeof v === 'string' && HEX.test(v);
}

module.exports = { validarConfigVisual, corValida, CAMPOS_COR, MAX_JSON, MAX_TEXTO };
