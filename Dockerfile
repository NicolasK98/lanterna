FROM node:25-alpine

# smartmontools: stato SMART dei dischi · lsblk: risalire dalla partizione al disco
# dbus: riavvio/spegnimento dell'host tramite systemd-logind
# tzdata: fusi orari (quello dell'host è rilevato all'avvio, o forzato con TZ)
RUN apk add --no-cache smartmontools hdparm lsblk dbus tzdata

WORKDIR /app
ENV NODE_ENV=production
# Senza limite V8 dimensiona l'heap sulla RAM dell'host e libera memoria pigramente.
# 96 MB sono abbondanti per Lanterna (heap reale ~10-20 MB) e forzano GC più frequenti.
ENV NODE_OPTIONS=--max-old-space-size=96

COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
 && npm cache clean --force

COPY src ./src
COPY public ./public

EXPOSE 8081
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-8081}/healthz" || exit 1

# L'immagine node ha un entrypoint di default: lo azzeriamo
ENTRYPOINT []
CMD ["node", "src/server.js"]
