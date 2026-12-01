export class ChallengeInputError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ChallengeInputError";
  }
}

export class ChallengeNotFoundError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ChallengeNotFoundError";
  }
}

export class ChallengeTicketError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ChallengeTicketError";
  }
}

export class ChallengeRateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super("Too many challenge requests");
    this.name = "ChallengeRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
