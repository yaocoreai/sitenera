FROM node:22.23.5-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache --virtual .native-build python3 make g++ && npm ci && apk del .native-build
COPY . .
ARG SERVICE_ORIGINS
RUN test -n "$SERVICE_ORIGINS" && npm run build:container --prefix apps/admin

FROM nginx:1.27-alpine
RUN apk add --no-cache libstdc++
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /app/apps/admin/package.json /app/apps/admin/src/features/admin/agent/route.ts /app/apps/admin/src/features/admin/agent/node.ts /app/apps/admin/src/features/admin/agent/container.mjs /app/apps/admin/.agent-build/container.json /opt/admin-agent/
COPY --from=build --chmod=755 /app/apps/admin/scripts/start-container.sh /docker-entrypoint.d/40-admin-agent.sh
COPY --from=build /app/deploy/container/admin/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/deploy/container/admin/html/ /usr/share/nginx/html/
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz || exit 1
