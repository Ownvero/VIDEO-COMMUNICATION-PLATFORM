FROM node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS builder
WORKDIR /app
COPY package.json package-lock.json ./
# Optional build secret for a TLS-intercepting proxy CA. It is mounted only for
# this step and never copied into either image layer.
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    npm ci --ignore-scripts --no-audit --no-fund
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
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 4173
CMD ["node","server/index.mjs"]
