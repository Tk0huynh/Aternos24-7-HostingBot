# ============================================================
#  Aternos24-7-HostingBot — explicit Docker build
#  Bypasses Railway/Railpack auto-detection (which can fail
#  before the app build even starts) with a fixed, reproducible
#  environment: Node 22 LTS on Debian slim.
# ============================================================

FROM node:22-slim

ENV NODE_ENV=production
ENV BOT_DATA_DIR=/app/data

WORKDIR /app

# 1) Install dependencies first — this layer is cached and only
#    re-runs when package.json / package-lock.json change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# 2) Copy the application source
COPY . .
RUN install -d -m 0750 -o node -g node /app/data
USER node

# The supervisor restarts the container if the bot stops reporting progress.
# No HTTP port is needed; health checks read a local status file.
HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=3 \
  CMD ["node", "scripts/healthcheck.js"]

CMD ["node", "scripts/supervisor.js"]
