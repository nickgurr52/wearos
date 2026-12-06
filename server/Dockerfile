FROM node:22-alpine

WORKDIR /app
COPY package.json server.js ./
RUN mkdir -p /app/data && chown node:node /app/data

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/app/data

USER node
EXPOSE 8080
VOLUME ["/app/data"]
CMD ["node", "server.js"]
