<p align="center">
  <img src="public/banner.png" alt="Mercadia Banner" width="100%">
</p>

# 🏛️ Mercadia

O terminal financeiro e gestor definitivo para coleções e decks de **Magic: The Gathering**. 

## 🚀 Funcionalidades
- **Análise de Coleção**: Obtenha insights detalhados sobre a composição, valor e raridade da sua coleção.
- **Gestão de Decks**: Organize seus decks, acompanhe o desempenho e preços.
- **Monitoramento de Preços**: Fique atualizado com as últimas tendências de preços e valores de mercado.
- **Interface Intuitiva**: Navegação fácil e design moderno para uma experiência fluida.

## 🧱 Arquitetura

| Parte | Arquivos | Papel |
|---|---|---|
| Coletor | `index.js`, `update.sh` (cron) | Baixa a coleção da LigaMagic e grava o retrato do dia em `historico_cartas`; resolve metadados de cartas novas |
| API + front | `server.js`, `src/`, `public/` | Express com login JWT; dashboard, inventário e decks |
| Metadados | `src/syncScryfall.js`, `src/updateMetadata.js`, `src/metadataResolver.js` | Espelha o bulk data do Scryfall e casa cada carta com a impressão certa |

## ⚙️ Configuração

1. `cp .env.example .env` e preencha as variáveis.
2. `npm install` (o Playwright é opcional; só o coletor usa: `npx playwright install --with-deps chromium`).
3. `npm run sync-scryfall` para popular o cache local do Scryfall.

## 📜 Scripts

| Comando | O que faz |
|---|---|
| `npm start` | Sobe o servidor (porta `PORT`, padrão 3003) |
| `npm run collect` | Roda o coletor uma vez (o cron usa `update.sh`) |
| `npm run sync-scryfall` | Recarrega o espelho do Scryfall (troca atômica, a tabela atual segue no ar) |
| `npm run update-metadata` | Resolve metadados pendentes de todo o histórico |
| `npm run backup` | Exporta histórico, metadados e decks para `backups/` (fora do git e da imagem Docker) |

## 🐳 Docker

`docker compose up -d --build` sobe só o servidor, atrás da rede externa `proxy`. O coletor roda fora do container, via cron no host.
