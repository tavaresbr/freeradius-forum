// Chave PUBLICA (Ed25519, SPKI em base64) que confere a assinatura dos pacotes de atualizacao.
// Vazia = assinatura nao conferida (como era antes). Preencha no servidor MESTRE rodando
// `node scripts/gerar-chave-update.js` (grava a publica aqui e mostra a privada para o .env do mestre);
// como este arquivo fica em backend/src, a propria atualizacao o distribui aos outros servidores.
// UPDATE_PUBLIC_KEY no .env, se definida, vale no lugar desta.
module.exports = { UPDATE_PUBLIC_KEY: "" };
