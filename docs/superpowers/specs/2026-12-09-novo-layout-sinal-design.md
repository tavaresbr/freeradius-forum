# Novo layout "Sinal" (design)

Aprovado pelo usuario em 2026-12-09 (mockups: sistema, landing, dashboard, lista, portal).

## Intencao
Painel calmo, legivel, que "acende" cor so quando algo esta vivo, custa dinheiro ou pede acao.

## Tokens
Tinta #0F2533, Nevoa #EDF2F5 (+ linha #D9E2E8), Ao vivo #00A28F, Sinal #0B6BFF, Ambar #FF8A1F (acao principal), Alerta #D9423B.
Fontes: Inter (variavel) para texto/titulos, JetBrains Mono para MAC/IP/valores. Raios: 18 paineis, 10 controles, pilula para estado.
Portal do cliente final continua com fontes do sistema (walled garden) e editavel por portal.

## Abordagem
Fundacao primeiro (tailwind tokens, remapeamento do tema claro do painel, menu lateral escuro), depois migracao por grupos de telas, um PR cada:
1. Fundacao + menu (este PR)  2. Publico/landing/login/registro  3. Dashboard  4. Equipamentos e Rede  5. Clientes e Vendas  6. WhatsApp  7. Marketing  8. Configuracoes e Super admin  9. Portais do cliente final.

## Nao-objetivos
Sem mudanca de backend, rotas ou comportamento; tema escuro do painel permanece como esta ate a ultima etapa.
