# syntax=docker/dockerfile:1.7
# Multi-stage build for CineFlow. Targets:
#   runner  - production web server (Next.js standalone output, non-root)
#   migrate - one-shot job: prisma migrate deploy + idempotent seed
ARG NODE_IMAGE=node:24.22.0-alpine3.23

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN apk add --no-cache libc6-compat openssl
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# prisma generate runs in postinstall; it needs a syntactically valid URL only.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Placeholders so Better Auth initialises quietly while routes are prerendered.
# Not used at runtime: the runner stage starts from a fresh image.
ENV BETTER_AUTH_SECRET=build-time-placeholder-not-a-secret-0000000000 \
    BETTER_AUTH_URL=http://localhost:3000
RUN npm run build

FROM deps AS migrate
COPY prisma ./prisma
COPY src/server ./src/server
COPY tsconfig.json ./
COPY --from=build /app/src/generated ./src/generated
ENV DATABASE_URL=""
CMD ["sh", "-c", "npx prisma migrate deploy && npx tsx prisma/seed.ts"]

FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=build --chown=nextjs:nodejs /app/public ./public
COPY --from=build /app/THIRD_PARTY_NOTICES.md ./THIRD_PARTY_NOTICES.md
USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
