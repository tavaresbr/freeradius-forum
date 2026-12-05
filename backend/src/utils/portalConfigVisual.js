// Validacao da configuracao visual do portal (Editor Visual): so cores hex, textos
// com tamanho limitado e JSON total limitado. Nada aqui vira HTML no servidor.
const CAMPOS_COR = ['cor_fundo_1', 'cor_fundo_2', 'cor_botao'];
const MAX_JSON = 200 * 1024; // 200 KB
const MAX_TEXTO = 2000;

const HEX = /^#[0-9a-fA-F]{6}$/;

// Fontes: so chaves de uma lista fixa (pilhas de fonte do SISTEMA, sem baixar nada:
// o walled garden do hotspot nao libera dominios de fontes). O CSS fica no front.
const FONTES = ['padrao', 'sans', 'serif', 'arredondada', 'humanista', 'mono'];
const RAIO_MIN = 0;
const RAIO_MAX = 32;

function raioValido(v) {
  return Number.isInteger(v) && v >= RAIO_MIN && v <= RAIO_MAX;
}
function fonteValida(v) {
  return typeof v === 'string' && FONTES.includes(v);
}
// Remove (sem erro) estilo invalido ja gravado, antes de entregar ao portal publico.
function estiloSeguro(cfg) {
  if (!cfg || typeof cfg !== 'object') return cfg;
  if (cfg.raio_borda !== undefined && !raioValido(cfg.raio_borda)) delete cfg.raio_borda;
  if (cfg.fonte !== undefined && !fonteValida(cfg.fonte)) delete cfg.fonte;
  return cfg;
}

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
  if (cfg.raio_borda !== undefined && cfg.raio_borda !== null && !raioValido(cfg.raio_borda)) {
    return { ok: false, erro: `Raio da borda inválido (use um número inteiro de ${RAIO_MIN} a ${RAIO_MAX})` };
  }
  if (cfg.fonte !== undefined && cfg.fonte !== null && !fonteValida(cfg.fonte)) {
    return { ok: false, erro: 'Fonte inválida' };
  }
  const limpo = { ...cfg };
  if (limpo.raio_borda === null) delete limpo.raio_borda;
  if (limpo.fonte === null) delete limpo.fonte;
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

module.exports = { validarConfigVisual, corValida, estiloSeguro, raioValido, fonteValida, FONTES, RAIO_MIN, RAIO_MAX, CAMPOS_COR, MAX_JSON, MAX_TEXTO };
