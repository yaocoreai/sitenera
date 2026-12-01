const serviceFailureKey = Symbol.for("platform.service.failure");

export class ServiceFailure extends Error {
  readonly [serviceFailureKey] = true;
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly headers?: Headers;
  readonly details?: unknown;

  constructor(
    input: Readonly<{
      status: number;
      code: string;
      message: string;
      requestId?: string;
      headers?: Headers;
      details?: unknown;
      cause?: unknown;
    }>,
  ) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause });
    this.name = "ServiceFailure";
    this.status = input.status;
    this.code = input.code;
    if (input.requestId !== undefined) this.requestId = input.requestId;
    if (input.headers !== undefined) this.headers = input.headers;
    if (input.details !== undefined) this.details = input.details;
  }
}

export function isServiceFailure(value: unknown): value is ServiceFailure {
  return value instanceof Error && Reflect.get(value, serviceFailureKey) === true;
}
