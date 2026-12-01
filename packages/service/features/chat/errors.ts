export class ChatError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ChatError";
    this.status = status;
    this.code = code;
  }
}

const failureCodes = new Set([
  "upstream_error", "server_error", "rate_limit_exceeded", "insufficient_quota", "invalid_request_error",
  "model_not_found", "context_length_exceeded", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED",
  "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET",
]);

export function chatFailureReason(error: unknown) {
  let reason = "unknown";
  let status: number | undefined;
  for (let depth = 0; depth < 5 && error && typeof error === "object"; depth++) {
    const cause = error as {
      name?: unknown; code?: unknown; type?: unknown; statusCode?: unknown; cause?: unknown; lastError?: unknown;
    };
    if (cause.name === "AbortError") return { reason: "aborted" };
    for (const code of [cause.code, cause.type]) {
      if (typeof code === "string" && failureCodes.has(code)) reason = code;
    }
    if (typeof cause.statusCode === "number" && Number.isInteger(cause.statusCode)
      && cause.statusCode >= 400 && cause.statusCode <= 599) status = cause.statusCode;
    error = cause.lastError ?? cause.cause;
  }
  return { reason, ...(status === undefined ? {} : { status }) };
}
