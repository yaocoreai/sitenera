# Service Requests and Validation

## Description

The HTTP transport places query parameters, the body, and uploaded files in `ctx.query`, `ctx.body`, and `ctx.files`. Business controllers validate these values using `ctx.parse` and schemas; a route declaration does not itself read the body.

## How It Works

Ordinary `GET` and `HEAD` requests do not read a body. Other requests parse JSON, text, forms, or multipart according to `Content-Type`; a nonempty body of an unknown type is passed to the handler as a stream and media type. Query and form values are arrays of strings, collecting repeated fields in occurrence order.

A route declaring `rawBody: true` reads raw bytes into `ctx.rawBody` without parsing the body; this branch takes precedence over ordinary method body handling. A direct `call` uses caller-supplied values and does not repeat HTTP parsing. A raw-body route requires `rawBody` and cannot also receive `body` or `files`; other routes cannot receive `rawBody`.

JSON, text, forms, and raw bytes are limited to 1 MiB. Multipart is limited to 16 MiB total and 32 parts, with 1 MiB of text in total. Unknown media types are passed as streams without the same read limit. The transport returns errors for malformed input, size limits, or unsupported charsets.

In `ctx.parse(schema, value, part)`, `part` is `query`, `body`, or `files`. Success returns the parsed value; failure returns 400 `invalid_input`, with the request part and validation issues but not the original value. Use `s.single` for single query or form values and `s.many` for multiple values; JSON fields use their respective schemas directly.

## Example

```ts
const query = ctx.parse(configValidator.query, ctx.query, "query");
```

`configValidator.query` uses `s.single` to read the configuration key. The actual entry point defines the validator.

## Entry Points

- `packages/service/common/route/http.ts`: HTTP request parsing and limits.
- `packages/service/common/route/controller.ts`: request context and `ctx.parse`.
- `packages/service/common/route/validator.ts`, `packages/platform/schema`: validators and shared schemas.
- `packages/service/common/config/validator.ts`: configuration request validation example.
