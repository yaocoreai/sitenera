FROM node:22.23.5-alpine AS node

FROM nginx:1.27-alpine

RUN apk add --no-cache libstdc++
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=admin-project /package.json /src/features/admin/agent/route.ts /src/features/admin/agent/node.ts /src/features/admin/agent/container.mjs /.agent-build/container.json /opt/admin-agent/
COPY --from=admin-project --chmod=755 /scripts/start-container.sh /docker-entrypoint.d/40-admin-agent.sh

COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY html/ /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz || exit 1
