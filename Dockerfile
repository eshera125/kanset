FROM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN npm ci

COPY . .
RUN npm run build

FROM node:22-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    KANSET_DATABASE_PATH=/var/lib/kanset/kanset.db \
    KANSET_ATTACHMENTS_DIR=/var/lib/kanset/attachments \
    KANSET_WALLPAPERS_DIR=/var/lib/kanset/wallpapers \
    KANSET_WEB_DIST_DIR=/app/apps/web/dist \
    KANSET_EDITION=self_hosted

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN npm ci --omit=dev \
    && npm cache clean --force \
    && mkdir -p /var/lib/kanset \
    && chown -R node:node /var/lib/kanset

COPY --from=builder --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
