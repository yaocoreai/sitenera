import { applyNoStore } from "./cache-control.ts";

export type JsonEnvelope = Readonly<{
  data: unknown;
  error: null | Readonly<{
    code: string;
    message: string;
    details?: unknown;
  }>;
  meta: Readonly<{ requestId: string }>;
}>;

export function serviceJsonEnvelope(
  data: unknown,
  requestId: string,
): JsonEnvelope {
  return Object.freeze({
    data,
    error: null,
    meta: Object.freeze({ requestId }),
  });
}

export function serviceErrorResponse(
  input: Readonly<{
    status: number;
    code: string;
    message: string;
    requestId: string;
    headers?: HeadersInit;
    details?: unknown;
  }>,
): Response {
  const headers = new Headers(input.headers);
  applyNoStore(headers, input.requestId);
  headers.set("content-type", "application/json");
  const body: JsonEnvelope = Object.freeze({
    data: null,
    error: Object.freeze({
      code: input.code,
      message: input.message,
      ...(input.details === undefined ? {} : { details: input.details }),
    }),
    meta: Object.freeze({ requestId: input.requestId }),
  });
  return Response.json(body, { status: input.status, headers });
}
