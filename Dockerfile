# Node 24 hat node:sqlite ohne Flag und gibt es für arm64 (Raspberry Pi 4/5, 64-Bit).
FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000

COPY server.js ./
COPY public ./public

# Datenbank liegt in einem Volume, damit sie Updates übersteht.
VOLUME ["/data"]
EXPOSE 3000

USER node
CMD ["node", "server.js"]
