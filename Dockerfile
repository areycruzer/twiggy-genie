FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
RUN apt-get update && apt-get install -y --no-install-recommends unzip ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /src/package.json /src/package-lock.json ./
COPY --from=build --chown=node:node /src/node_modules ./node_modules
COPY --from=build --chown=node:node /src/build ./build
COPY --from=build --chown=node:node /src/dist ./dist
COPY --from=build --chown=node:node /src/migrations ./migrations
RUN chown node:node /app
USER node
EXPOSE 3000
CMD ["sh", "-c", "node build/scripts/migrate.js && node build/scripts/seed.js && exec node build/server/main.js"]
