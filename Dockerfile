FROM node:24-bookworm-slim AS base
WORKDIR /app
COPY package*.json ./
FROM base AS build
RUN npm ci --engine-strict --no-audit --no-fund
COPY . .
RUN npm run build
FROM base AS production
ENV NODE_ENV=production SUNO_HOST=0.0.0.0
RUN npm ci --omit=dev --engine-strict --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY src/server ./src/server
COPY src/domain ./src/domain
COPY src/shared ./src/shared
COPY tsconfig.json ./
USER node
EXPOSE 4180
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.SUNO_PORT||process.env.PORT||4180)+'/healthz').then(r=>process.exit(r.status===204?0:1))"]
CMD ["node","--import","tsx","src/server/index.ts"]
