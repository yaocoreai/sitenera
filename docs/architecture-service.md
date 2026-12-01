# Service Architecture

Service implements public queries, administrative writes, and background business tasks. See [Architecture](architecture.md) for dependencies and request flow and the [Service index](service.md) for capabilities and features.

## Organization

`packages/service/features` is divided into business contexts including administrators, analytics, chat, CMS, comments, guests, installation, members, and surveys; CMS subdirectories share one context. A `common` capability with its own tables also has a separate data boundary. Other bounded contexts and `packages/service/app` call use cases only through that context's root `service.ts`. They do not reach a subdirectory `service.ts` or other private implementations. CMS values and predicates with no I/O live in `packages/service/features/cms/contract` and may be imported directly. CMS type registration uses only `packages/service/features/cms/extension.ts`. The composition root loads each context's `route.ts`, `middleware.ts`, and `background.ts`. CMS value-type factories are exported by their owning modules and registered in `app/cms.ts`. Public-site maintenance commands call use cases through `packages/service/app/maintenance.ts`. `common` does not reference `app`; the composition root registers capabilities and background directories. `app/cms.ts`, `app/capabilities.ts`, and `app/background-modules.ts` clear the previous module-level registration on each evaluation, because the dev server re-evaluates those files while leaving the registry modules cached. See the [development skill](../.agents/skills/development/SKILL.md) for dependency rules.

Service uses Platform's schema and capability entry points without importing Theme or Admin. It associates with Admin only through public HTTP `/_/*`. Platform selects drivers and deployment environments. CMS contracts live in `packages/service/features/cms/contract`, which theme templates do not import.

CMS composition is in `packages/service/app/cms.ts`: each registration includes value types, and public-reference registrations also provide resources and resolvers. Built-in types and survey are listed in `registrations`. Removing a `manifest: false` registration and its import removes that type from storage, resolution, and public references; `manifest: true` value types must exactly cover `manifestPropertyTypeNames`. Value-type registration decides entry columns, encoding, filters, and the values returned by public reads. Management APIs exchange those read values, not the raw column form. See [Model Fields](cms-field.md).

## Calls and Background Tasks

`packages/service/app/route-modules.ts` registers module keys and on-demand loaders. HTTP enters through `apps/sitenera/src/service/pages/_/[...path].ts`; in-process calls and HTTP share the route execution chain. Public pages call `public.cms-page.get`. See [Routes](service-route.md), [Middleware](service-middleware.md), and [Responses](service-response.md) for request and error handling.

`packages/service/app/background-modules.ts` registers queues and background modules. Queue, event, and schedule execution depends on deployment role; see [Queue](service-queue.md), [Events](service-event.md), [Schedules](service-schedule.md), and [Deployment](deployment.md). Related database statements are committed through `batch`, with queue sends after the relevant commit.

Persistent jobs, event deliveries, and schedule runs renew their lease and settle their result with the attempt ID generated at claim time. After another attempt takes over, renewal returns false and a late result cannot overwrite the current record. Direct jobs and events carry their payload in the transport message and skip these persistence operations.

## Background processing architecture

```mermaid
flowchart LR
  UseCase["Service use case"] --> Job["Job"]
  UseCase --> Event["Event and subscriber deliveries"]
  Tick["Node heartbeat or Workers Cron"] --> Schedule["Schedule runs"]
  Schedule --> Handler["Schedule handler"]
  Handler --> Job
  Job --> Transport["Platform queue"]
  Event --> Transport
  Event --> Inline["Optional first inline delivery"]
  Job --> DB[("Durable state")]
  Event --> DB
  Schedule --> DB
  Transport --> Consumer["Consumers"]
  Consumer --> DB
  Tick --> Recovery["Recover and dispatch due work"]
  DB --> Recovery
  Recovery --> Transport
  DB --> Admin["Admin runs and backlog"]
```

Default and named queues can carry both jobs and event deliveries. Event subscribers can use different queue keys and persistent events can run their first delivery after commit in the request. Node standalone uses one memory consumer pool, containers use Redis, and Workers use Cloudflare Queues. Durable jobs, subscriber deliveries, and schedule runs renew and settle with their claim's execution ID. A superseded execution cannot extend its lease or replace a newer result. Direct jobs and deliveries carry the payload and skip persistent attempt updates. Consumers and heartbeat recover the handoff between transport acknowledgement and database settlement. See [Background performance](service-performance.md).

## Entry Points

- `packages/service/features/<context>/service.ts`: use cases that context exposes. CMS is `packages/service/features/cms/service.ts`.
- `packages/service/features/cms/extension.ts`: CMS type registration for other contexts.
- `packages/service/features/cms/contract`: CMS values and predicates with no I/O.
- `packages/service/app/maintenance.ts`: use cases called by public-site maintenance commands.
- `packages/service/app/cms.ts`: CMS configuration.
- `packages/service/app/route-modules.ts`, `background-modules.ts`: route and background-module registration.
- `packages/service/app/capabilities.ts`: application capability registration.
- `packages/service/common`, `features`: shared capabilities and business contexts.
- `apps/sitenera/src/service/pages/_/[...path].ts`: public-site HTTP entry point.
