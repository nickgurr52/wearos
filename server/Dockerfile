FROM node:22-alpine

RUN apk add --no-cache su-exec

WORKDIR /app
COPY package.json server.js ./
COPY public ./public

ENV NODE_ENV=production \
    PORT=8080 \
    WEB_PORT=8090 \
    DATA_DIR=/app/data

# 8080: API for the watch app · 8090: website for users
EXPOSE 8080 8090
VOLUME ["/app/data"]
# Starts as root only to make the mounted data folder writable (on Linux, Docker creates it owned
# by root), then runs the server as the unprivileged "node" user.
CMD ["sh", "-c", "mkdir -p /app/data && chown -R node:node /app/data && exec su-exec node node server.js"]
