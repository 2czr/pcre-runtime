FROM node:22-alpine@sha256:4d64b49e6c891c8fc821007cb1cdc6c0db7773110ac2c34bf2e6960adef62ed3
WORKDIR /app
COPY package.json ./
COPY package-lock.runtime.json ./package-lock.json
RUN npm pkg delete devDependencies && npm ci --omit=dev --ignore-scripts --no-fund --no-audit --registry=https://registry.npmjs.org && npm cache clean --force
COPY modules/ modules/
COPY docker/ docker/
ENV NODE_ENV=production PCRE_CONFIG=/state/pcre.local PGPORT=5432 PCRE_PORT=43872 PCRE_CONTAINER_NETWORK=1
EXPOSE 43872
USER node
CMD ["node","modules/http/dist/server.js"]
