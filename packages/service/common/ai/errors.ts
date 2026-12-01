import type { AIRunStep } from "./contracts.ts";

export class AIError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AIError";
  }
}

export class AIInvalidJsonError extends AIError {}

export class AINotConfiguredError extends AIError {
  constructor(message = "AI provider is not configured") {
    super(message);
    this.name = "AINotConfiguredError";
  }
}

export class AIAgentDisabledError extends AIError {
  constructor(agent: string) {
    super(`AI agent is disabled: ${agent}`);
    this.name = "AIAgentDisabledError";
  }
}

export class AIProviderDisabledError extends AIError {
  constructor(provider: string) {
    super(`AI provider is disabled: ${provider}`);
    this.name = "AIProviderDisabledError";
  }
}

export class AIMaxStepsError extends AIError {
  readonly steps: readonly AIRunStep[];

  constructor(agent: string, steps: readonly AIRunStep[]) {
    super(`AI agent exceeded maxSteps: ${agent}`);
    this.name = "AIMaxStepsError";
    this.steps = steps;
  }
}
