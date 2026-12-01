FROM node:22.23.5-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN apk add --no-cache --virtual .native-build python3 make g++ && npm ci && apk del .native-build

COPY . .
ARG SITE_HOSTS
RUN npm run build:container && ./node_modules/.bin/esbuild deploy/container/duckdb/telemetry.mjs --bundle --platform=node --packages=external --format=esm --outfile=deploy/container/sitenera/dist/telemetry.mjs

FROM node:22.23.5-alpine

WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV SERVICE_DEPLOYMENT=container

COPY package.json package-lock.json ./
RUN apk add --no-cache --virtual .native-build python3 make g++ && npm ci --omit=dev && apk del .native-build && npm cache clean --force && chown -R node:node /app

COPY --from=builder --chown=node:node /app/deploy/container/sitenera/dist ./dist

COPY --from=builder --chown=node:node /app/node_modules/lucide-react ./node_modules/lucide-react
RUN mkdir -p /app/ipc /app/static-documents && chown node:node /app/ipc /app/static-documents

USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "const host=process.env.HEALTH_HOST; require('node:http').get('http://127.0.0.1:3000/',{headers:{Host:host || 'localhost'}},r=>{r.resume();process.exitCode=(host ? r.statusCode===200 : r.statusCode<500) ? 0 : 1}).on('error',()=>process.exit(1))"

CMD ["node", "./dist/server/boot.mjs"]
