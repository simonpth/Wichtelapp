# Node 24 enthält node:sqlite, die App braucht keine weiteren Pakete.
FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000 \
    PUBLIC_PORT=3001 \
    ADMIN_HOST=0.0.0.0

COPY server.js ./
COPY public ./public

# Datenbank liegt in einem Volume, damit sie Updates übersteht. Der Ordner muss dem
# Benutzer "node" gehören, ein neues benanntes Volume übernimmt diese Rechte.
RUN mkdir /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 3000 3001

USER node
CMD ["node", "server.js"]
