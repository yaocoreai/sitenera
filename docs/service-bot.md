# Service Bot Detection

## Description

`app.bot()` classifies automated traffic using a request or caller-supplied signals, returning the detection source, capability level, and classification.

## How It Works

`resolve(ctx)` first reads the request's Cloudflare `botManagement`. When that object is absent, it reads related Cloudflare headers only if the proxy is trusted; otherwise it falls back to a User-Agent heuristic. `classify(signal)` classifies an existing signal without reading the request. Without explicit options, resolution is reused for the same request context.

Proxy-header trust defaults to `TRUST_PROXY` and can be overridden with `trustProxy` for a single `resolve`. Verified bots are classified first; a Cloudflare score of 1 is automated, 2–29 likely automated, and 30–99 likely human. Without a usable score, User-Agent may provide a heuristic; without signals, the result is unknown. Heuristic results are not authentication.

## Example

```ts
const bot = await app.bot();
const fromRequest = bot.resolve(ctx);
const fromSignal = bot.classify(signal);
```

## Entry Points

- `packages/service/common/bot/capability.ts`: request signal extraction and result caching.
- `packages/service/common/bot/bot.ts`: signal and score classification.
