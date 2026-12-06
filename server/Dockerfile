FROM node:22-alpine

RUN apk add --no-cache su-exec

WORKDIR /app
COPY package.json server.js ./

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/app/data

EXPOSE 8080
VOLUME ["/app/data"]
# Starts as root only to make the mounted data folder writable (on Linux, Docker creates it owned
# by root), then runs the server as the unprivileged "node" user.
CMD ["sh", "-c", "mkdir -p /app/data && chown -R node:node /app/data && exec su-exec node node server.js"]
