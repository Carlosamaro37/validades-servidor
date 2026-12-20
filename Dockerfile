# better-sqlite3 e nativo: compila-se numa fase a parte para a imagem final ficar pequena
FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json server.js db.js backup.js ./
COPY public ./public
RUN mkdir -p /dados && chown -R node:node /dados /app
USER node
ENV DATA_DIR=/dados PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
