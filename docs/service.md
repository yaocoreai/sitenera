# Service

Service implements public queries, administrative writes, and background business tasks. HTTP `/_/*` and in-process `call` use the same routes. `cms-page` supplies public-page data, which Platform adapts for Theme. See [Service Architecture](architecture-service.md) for overall boundaries.

## Requests and Application

- [Context](service-context.md), [Capabilities](service-capability.md): `app`, `ctx`, and lazy-loaded capabilities.
- [Routes](service-route.md), [Middleware](service-middleware.md), [HTTP](service-http.md): registration, execution chain, and transport.
- [Requests and Validation](service-request.md), [Responses and Errors](service-response.md): input, output, and failures.
- [Sessions](service-auth.md), [Challenges](service-challenge.md): audience authentication and one-time tickets.
- [Remote Bridge](service-bridge.md): remote capability calls.

## Data and Capabilities

- [Database](service-database.md), [Cache](service-cache.md), [Coordination](service-coordination.md): persistent data and runtime resources.
- [Geolocation](service-geo.md), [Bot Detection](service-bot.md), [Cryptography](service-crypto.md): request signals and cryptographic capabilities.
- [Configuration](service-config.md), [Enums](service-enums.md), [Email](service-email.md), [Translation](service-translation.md), [AI](service-ai.md): shared services.
- [Payments](service-payment.md): checkout, charges, refunds, and subscriptions.
- [Object Storage](service-storage.md), [Telemetry](service-telemetry.md): files and append-only detail records.
- [Queue](service-queue.md), [Events](service-event.md), [Scheduling](service-schedule.md), [Background Processing Timeliness](service-performance.md): asynchronous work and recovery.

## Business and Operations

- [CMS](cms.md): site, content models, and public resolution.
- [Chat form notification emails](chat-email.md): recipient configuration, templates, and variables.
- [Comments](comment.md): threads, identity, and policies.
- [Site Analytics](service-analytics.md): visit collection and reporting.
- [Deployment](deployment.md), [Commands](commands.md), [Environment Variables](environment.md): build targets, maintenance, and configuration.

Empty-database installation routes are `public.install.status`, `public.install.setting-ticket`, and `public.install.setup`; theme-manifest synchronization uses `admin.cms-sync.sync`. Registered modules and methods are defined in `packages/service/app/route-modules.ts` and each module's `route.ts`.
