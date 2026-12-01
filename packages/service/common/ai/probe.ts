import type { AIProtocol } from "./contracts.ts";
import { AIError } from "./errors.ts";

const timeoutMs = 15_000;

export type AIProviderProbe = Readonly<{
  ok: true;
  status: number;
}>;

export async function probeAIProvider(input: Readonly<{
  protocol: AIProtocol;
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}>): Promise<AIProviderProbe> {
  const headers = new Headers({ accept: "application/json" });
  try {
    if (input.protocol === "anthropic") {
      headers.set("x-api-key", input.apiKey);
      headers.set("anthropic-version", "2023-06-01");
    } else {
      headers.set("authorization", `Bearer ${input.apiKey}`);
    }
  } catch (error) {
    throw new AIError("AI provider apiKey contains a character that cannot be sent", { cause: error });
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(`${input.baseUrl}/models`, {
    method: "GET",
    headers,
    redirect: "manual",
    signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout,
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "AI provider probe failed";
    throw new AIError(message, { cause: error });
  });
  if (response.status === 401 || response.status === 403) {
    throw new AIError(`AI provider rejected the key: ${response.status}`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new AIError(`AI provider models endpoint returned ${response.status}`);
  }
  return { ok: true, status: response.status };
}
