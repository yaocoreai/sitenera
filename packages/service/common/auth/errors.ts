export class AuthRejected extends Error {
  constructor(message = "Authentication failed") {
    super(message);
    this.name = "AuthRejected";
  }
}

export class AuthConflict extends Error {
  constructor(message = "Contact is already used") {
    super(message);
    this.name = "AuthConflict";
  }
}

export class AuthNotFound extends Error {
  constructor(message = "Session was not found") {
    super(message);
    this.name = "AuthNotFound";
  }
}
