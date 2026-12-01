# Service Responses and Errors

## Description

Handlers use `ctx` to return JSON, text, files, streams, NDJSON, empty responses, or redirects. The HTTP gateway converts results into HTTP responses; in-process calls return the result object and headers without an HTTP envelope.

## How It Works

`ctx.json` accepts a 2xx status; the HTTP body is `{ data, error: null, meta }`. `ctx.fail` terminates processing with a 4xx or 5xx failure. HTTP converts it to an error envelope, while an in-process call throws `ServiceFailure`. `ctx.cookie` reads, sets, or clears cookies. `ctx.header` sets other headers but rejects direct `Set-Cookie` writes. `ctx.redirect` accepts only 301 or 302 and an internal path beginning with a single `/`.

Responses default to `no-store`; headers set by a handler are generally retained, while file responses use their own file-cache options. Failure responses retain headers and cookies already set and use `no-store`. Empty responses and redirects have no JSON body.

In a failure envelope, `details` is optional and `requestId` corresponds to the `x-request-id` response header:

```json
{
  "data": null,
  "error": { "code": "invalid_input", "message": "Invalid input" },
  "meta": { "requestId": "request-id" }
}
```

A `ctx.parse` failure uses `invalid_input`; details include the request part and validation issues, without echoing the original value. Uncaught exceptions are logged and converted to 500 `internal_error`; aborted requests become 499 `request_aborted`. A failure before stream output begins can use the error envelope; a failure after NDJSON output begins uses an error event.

## Example

```ts
return ctx.json(await readInstallStatus(ctx.app));
```

Callers should handle failures by HTTP status and error `code`, not the English message. Common transport errors include 403 `origin_forbidden`, 404 `route_not_found`, 405 `method_not_allowed`, 413 `input_too_large`, and 415 `unsupported_media_type`; `details.allow` on a 405 lists allowed methods.

## Entry Points

- `packages/service/common/route/controller.ts`, `cookie.ts`: results, headers, cookies, and failures.
- `packages/service/common/route/http.ts`, `ndjson.ts`: execution and exception conversion, and stream error events.
- `apps/sitenera/src/service/gateway.ts`: HTTP response conversion.
- `packages/platform/http/error-response.ts`, `failure.ts`, `cache-control.ts`: error envelope, `ServiceFailure`, and cache control.
