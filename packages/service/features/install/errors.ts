export class InstallAlreadyConfigured extends Error {
  constructor() {
    super("Installation is already configured");
    this.name = "InstallAlreadyConfigured";
  }
}

export class InstallValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallValidationError";
  }
}
