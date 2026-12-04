# Omvrti API: production image. Build from the repo root:
#   docker build -t omvrti-api .
#   docker run -p 4000:4000 --env-file .env.production omvrti-api
# The web app is static files and is hosted separately (see docs/DEPLOY.md).
FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production \
    LOG_LEVEL=info \
    PORT=4000

# Install only the API's and the shared package's runtime dependencies (no Expo / React Native).
# Every workspace's package.json must be present for `npm ci` to accept the lockfile.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/mobile/package.json apps/mobile/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev -w @omvrti/api -w @omvrti/shared && npm cache clean --force

# Source. The API runs TypeScript directly with tsx (no build step) and migrates the DB on start.
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api

USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "apps/api/src/index.ts"]
