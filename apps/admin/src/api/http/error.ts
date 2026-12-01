export type HttpErrorKind =
  | 'network'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'rate_limited'
  | 'server'
  | 'unknown';

export type HttpErrorOptions = {
  status?: number;
  code?: string | number;
  details?: unknown;
  requestId?: string;
  kind?: HttpErrorKind;
  retryable?: boolean;
};

export class HttpError extends Error {
  status?: number;
  code?: string | number;
  details?: unknown;
  requestId?: string;
  kind: HttpErrorKind;
  retryable: boolean;

  constructor(message: string, options: HttpErrorOptions = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
    this.kind = options.kind ?? classifyHttpErrorKind(options.status);
    this.retryable = options.retryable ?? isRetryableHttpError(this.kind, options.status);
  }
}

export function classifyHttpErrorKind(status?: number): HttpErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 422) return 'validation';
  if (status === 429) return 'rate_limited';
  if (status !== undefined && status >= 500) return 'server';
  return 'unknown';
}

export function isRetryableHttpError(kind: HttpErrorKind, status?: number) {
  return kind === 'network'
    || kind === 'timeout'
    || kind === 'rate_limited'
    || (kind === 'server' && status !== 501 && status !== 505);
}
