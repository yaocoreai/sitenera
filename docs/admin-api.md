# Admin API

The public site hosts the Service HTTP API. Admin and external agents use `/_/admin/*` for management. Admin also uses `/_/public/*` for sign-in, installation, and site identity. Each route defines its authentication requirements. See [Admin architecture](architecture-admin.md) and [Service architecture](architecture-service.md).

| Caller | Base address | Authentication |
| --- | --- | --- |
| Admin browser app | First `SERVICE_ORIGINS` entry, defaulting to `http://localhost:3000` | Admin session cookie with `credentials: "include"` |
| External agent | `SITENERA_ORIGIN` | `Authorization: Bearer <AGENT_TOKEN>` |
| Agent guide reader | Admin origin, `/llms.txt` and `/llms/<slug>.txt` | Bearer token on deployed Admin, direct reads on the development server |

Sign in with `POST /_/public/admin-session/create`. Create an Agent token on the account credentials page. The plaintext token is returned once. The `admin` audience checks Agent authentication and then Admin session authentication. Route permissions and business conditions still apply. Browser callers need an allowed Origin. Server and CLI callers may omit it. See [Authentication](service-auth.md) and [Environment variables](environment.md).

## Routes and parameters

`defineRoute` is authoritative. Convert the dotted audience, module, and action to slash-separated segments and prepend `/_/`. For example, `GET admin.cms-site.read` becomes `GET /_/admin/cms-site/read`. One path can register multiple methods. See [Service routing](service-route.md).

| Handler input | HTTP encoding |
| --- | --- |
| `ctx.query` | URL query. Repeated keys arrive as ordered string arrays |
| `ctx.body` | JSON with `Content-Type: application/json`, including when the API declares a DELETE body |
| `ctx.files` | `multipart/form-data` with the route's fields and file constraints |

The generic Admin client encodes string, number, and boolean GET values, omitting empty strings, null, and undefined. Follow `ctx.parse` and its schema for defaults, required fields, constraints, filtering, pagination, and concurrency fields such as `expectedRevision`. The generic client removes top-level `siteId` for the current single-site CMS. See [Requests and validation](service-request.md) and [CMS site](cms-site.md).

## Responses and errors

Successful JSON is `{ data, error: null, meta }`. The Admin client unwraps `data`. Failed JSON is `{ data: null, error: { code, message, details? }, meta: { requestId } }`. The client raises `HttpError` and notifies the session layer on 401. Use `meta.requestId` or `x-request-id` to find logs.

| Status | Check |
| --- | --- |
| `400 invalid_input` | Compare the affected request part and field details with the schema |
| `401 auth_session_required` or `auth_session_invalid` | Verify the session or Agent token |
| `403 origin_forbidden` | Verify the browser Origin and allowlist |
| `404 route_not_found` or `405 method_not_allowed` | Verify the public-site address, path, and method |
| `500 internal_error` | Retain the request ID for diagnosis |

Read files, text, streams, redirects, and empty responses according to the route. Once assistant NDJSON streaming starts, errors can arrive as stream events. Send signed uploads directly to the returned URL with the specified method and headers for each part. See [Service responses](service-response.md) and [Object storage](service-storage.md).

For example, `GET` and `PATCH` can share `/_/admin/comment/settings`. Handle typed errors using `error.code` and `error.details`. The live assistant uses `application/x-ndjson` for streamed updates and terminal events.

## Read and maintain contracts

Use Admin's `/llms.txt` index to find the relevant guide and generated API contract. Append its API paths to the public-site origin.

```bash
curl --silent --show-error --fail-with-body \
  -H "Authorization: Bearer ${AGENT_TOKEN}" \
  -H 'Accept: application/json' \
  "${SITENERA_ORIGIN}/_/admin/cms-site/read"
```

Maintain routes, validation, and use cases in the owning Service context. Register new modules in the route composition root. In Admin, maintain calls and types under `src/api/modules` and use `requestService` for ordinary JSON requests. Regenerate Agent snapshots after changes to documented contracts and append `--check` to verify them.

```bash
node --import ./apps/sitenera/tests/register-alias.mjs apps/sitenera/scripts/openapi/export-agent-contracts.ts
```

## Code entry points

- Service route composition and audience authentication. [Route modules](../packages/service/app/route-modules.ts), [middleware](../packages/service/app/middlewares.ts)
- HTTP conversion and Admin request handling. [Public gateway](../apps/sitenera/src/service/gateway.ts), [Admin HTTP client](../apps/admin/src/api/http/function.ts)
- Guide registration and generated contracts. [Agent registration](../apps/admin/src/config/agent.ts), [contract export](../apps/sitenera/scripts/openapi/export-agent-contracts.ts)
