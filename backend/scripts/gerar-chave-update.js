// Uso (so no servidor MESTRE, uma vez): node scripts/gerar-chave-update.js
// Gera o par de chaves que assina os pacotes de atualizacao. Grava a chave PUBLICA em
// src/constants/updatePublicKey.js (vai aos outros servidores na proxima atualizacao) e mostra a
// PRIVADA, que vai SO no backend/.env do mestre como UPDATE_SIGNING_KEY. Rodar de novo troca o par:
// os servidores que ja tem a chave antiga recusam pacotes ate receberem a nova por outro caminho.
const fs = require("fs");
const path = require("path");
const { gerarPar } = require("../src/utils/assinaturaUpdate");

const destino = path.join(__dirname, "../src/constants/updatePublicKey.js");
const atual = fs.readFileSync(destino, "utf8");
if (!/UPDATE_PUBLIC_KEY: ""/.test(atual) && !process.argv.includes("--trocar")) {
  console.error("Ja existe uma chave publica gravada. Use --trocar para gerar outro par (leia o aviso no topo deste arquivo).");
  process.exit(1);
}
const { privada, publica } = gerarPar();
fs.writeFileSync(destino, atual.replace(/UPDATE_PUBLIC_KEY: "[^"]*"/, `UPDATE_PUBLIC_KEY: "${publica}"`));
console.log("Chave publica gravada em src/constants/updatePublicKey.js");
console.log("\nColoque esta linha no backend/.env do servidor MESTRE e reinicie o PM2 (nao compartilhe, nao commite):\n");
console.log(`UPDATE_SIGNING_KEY=${privada}\n`);
