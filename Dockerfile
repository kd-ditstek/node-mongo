# syntax=docker/dockerfile:1.7
# Production image: small, non-root, dependencies installed reproducibly from the lockfile.
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS base
WORKDIR /app
ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

# --- Production dependencies only (argon2 ships prebuilt binaries, no compiler needed) ---
FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

# --- Verification stage: syntax check + app/OpenAPI load. `docker build --target verify .` ---
FROM base AS verify
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
RUN node scripts/build.js

# --- Runtime ---
FROM base AS runtime
LABEL org.opencontainers.image.title="node-mongo-enterprise-starter" \
      org.opencontainers.image.description="Node.js + Express + MongoDB enterprise backend starter"
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts
RUN mkdir -p /app/storage && chown node:node /app/storage
USER node
ENV PORT=4000
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The API and worker share the image; the worker runs with `node src/worker.js`.
CMD ["node", "src/server.js"]
