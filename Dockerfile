FROM node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS builder
WORKDIR /app
COPY package.json package-lock.json ./
# Corporate proxies may require an additional CA only for the build.
RUN --mount=type=secret,id=npm_ca \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --ignore-scripts --no-audit --no-fund --strict-ssl=true
COPY scripts/build.mjs scripts/
COPY tsconfig.json ./
COPY public/ public/
COPY src/ src/
RUN npm run build

FROM node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 DATA_DIR=/data
WORKDIR /app
COPY --from=builder /app/dist/ dist/
COPY --from=builder /app/node_modules/postgres/ node_modules/postgres/
COPY server/ server/
COPY tools/s3.mjs tools/
COPY src/contracts.ts src/model.ts src/
# A private source checkout can carry owner-only modes through COPY.
RUN chmod -R a+rX /app && mkdir /data && chown node:node /data
USER node
EXPOSE 4173
CMD ["node","server/index.mjs"]
