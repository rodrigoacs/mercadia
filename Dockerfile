FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

# Playwright é opcional: só o coletor (cron, fora do container) usa
RUN npm ci --omit=dev --omit=optional

COPY . .

RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 3003

CMD ["node", "server.js"]
