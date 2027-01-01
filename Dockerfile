# syntax=docker/dockerfile:1.7

# ---------- deps ----------
FROM node:24-bookworm-slim AS deps
WORKDIR /app

# better-sqlite3 needs a toolchain to build its native binding from source.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm ci

# ---------- builder ----------
FROM node:24-bookworm-slim AS builder
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
# A dummy secret keeps `next build` happy; the real one is supplied at runtime.
ENV SESSION_SECRET=build_time_placeholder_secret_at_least_32_chars
RUN npm run build

# ---------- runner ----------
FROM node:24-bookworm-slim AS runner
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATABASE_PATH=/data/amethyst.db
# SESSION_COOKIE_SECURE is left unset: the login cookie is secure over HTTPS (behind a proxy or tunnel)
# and plain over LAN http, decided per request. Set it to true/false to force one.

# Standalone server, static assets, and public folder.
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY scripts/reset-second-step.mjs ./
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# Strip CRLF in case the repo was checked out on Windows; it would break the shebang.
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod +x /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /data /app/public/uploads && chown node:node /data /app/public/uploads \
    && date -u +%Y-%m-%dT%H:%M:%SZ > /app/.build-time

EXPOSE 3000

# No USER line: docker-entrypoint.sh fixes the data folders' ownership as root, then drops to the node user.
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
