# BTC Treasury Analyzer — production image
# Listens on port 80 inside the container; map it to any host port (docker-compose.yml uses 2100:80).
FROM node:22-alpine

# let the unprivileged "node" user bind port 80
RUN apk add --no-cache libcap && setcap 'cap_net_bind_service=+ep' /usr/local/bin/node

WORKDIR /app
ENV NODE_ENV=production \
    PORT=80 \
    BTA_CACHE_DIR=/data

COPY package.json package-lock.json ./
# one runtime dependency: unpdf (pdf.js text extraction for Capital B / Metaplanet disclosures)
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js edgar.js rns.js docs.js ./
COPY public ./public
COPY data ./data

# app files must be world-readable for the unprivileged "node" user, whatever modes the build context had
# (files copied with mode 600 crash the container with EACCES on /app/server.js)
RUN chmod -R a+rX /app
# cache of SEC filings / prices survives restarts when /data is a volume
RUN mkdir -p /data && chown -R node:node /data
VOLUME ["/data"]

USER node
EXPOSE 80
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:80/api/status >/dev/null || exit 1
CMD ["node", "server.js"]
