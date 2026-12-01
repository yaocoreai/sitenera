import { z } from "zod";
import { HttpError } from "../../../api/http/error.ts";
import type { AssistantBrowserToolResult } from "../../../api/modules/ai.ts";
import { definePageAction, type PageActionResult } from "../../../common/agent/runtime.ts";

const input = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("confirm"), message: z.string().trim().min(1).max(600) }),
  z.strictObject({ kind: z.literal("text"), message: z.string().trim().min(1).max(600) }),
  z.strictObject({ kind: z.literal("verify_password") }),
]);
const lifetimeMs = 120_000;
export const userContentLimit = 2_000;

type InteractionInput = z.infer<typeof input>;
export type UserInteraction = InteractionInput & { id: string; expiresAt: number; signal: AbortSignal };
type Completion =
  | { status: "confirmed" | "cancelled" | "expired" }
  | { status: "submitted"; content: string }
  | { status: "verified"; verified: true };

export async function deliverUserInteractionReceipt(
  receipt: AssistantBrowserToolResult,
  expiresAt: number,
  signal: AbortSignal,
  submit: (receipt: AssistantBrowserToolResult, signal: AbortSignal) => Promise<{ accepted: true }>,
) {
  for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return undefined;
    const timeout = AbortSignal.timeout(Math.min(3_000, remaining));
    try {
      return await submit(receipt, AbortSignal.any([signal, timeout]));
    } catch (error) {
      const temporary = timeout.aborted || (error instanceof HttpError &&
        (error.kind === "network" || error.kind === "timeout" || [500, 502, 503, 504].includes(error.status ?? 0)));
      if (!temporary) return undefined;
    }
  }
  return undefined;
}

export function createUserInteractions() {
  let pending: { request: UserInteraction; lifetime: AbortController; timer: ReturnType<typeof setTimeout> } | undefined;
  const listeners = new Set<() => void>();
  const receipts = new Map<string, Completion>();
  const notify = () => { for (const listener of listeners) listener(); };

  function release() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.lifetime.abort();
    pending = undefined;
    notify();
  }

  function finish(id: string, result: Completion) {
    if (pending?.request.id !== id) return;
    if (receipts.size >= 12) receipts.delete(receipts.keys().next().value!);
    receipts.set(id, Date.now() >= pending.request.expiresAt ? { status: "expired" } : result);
    release();
  }

  function expirePending() {
    if (pending && Date.now() >= pending.request.expiresAt) finish(pending.request.id, { status: "expired" });
  }

  function readReceipt(interactionId: string): PageActionResult {
    expirePending();
    if (pending?.request.id === interactionId) return { status: "awaiting_confirmation", output: { interactionId } };
    const result = receipts.get(interactionId);
    return result ? { status: "ok", output: { interactionId, ...result } }
      : { status: "unavailable", output: { reason: "user_interaction_unavailable" } };
  }

  return {
    getSnapshot: () => pending?.request,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clear() {
      receipts.clear();
      release();
    },
    waitForReceipt(interactionId: string, signal: AbortSignal): Promise<PageActionResult> {
      return new Promise((resolve) => {
        function read() {
          const result = readReceipt(interactionId);
          if (result.status === "awaiting_confirmation") return;
          listeners.delete(read);
          signal.removeEventListener("abort", cancel);
          resolve(result);
        }
        function cancel() {
          finish(interactionId, { status: "cancelled" });
          read();
        }
        listeners.add(read);
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) cancel();
        else read();
      });
    },
    cancel: (id: string) => finish(id, { status: "cancelled" }),
    complete(id: string, content?: string) {
      const request = pending?.request;
      if (request?.id !== id) return;
      if (request.kind === "verify_password") finish(id, { status: "verified", verified: true });
      else if (request.kind === "confirm") finish(id, { status: "confirmed" });
      else if (content?.trim() && content.length <= userContentLimit) finish(id, { status: "submitted", content });
    },
    actions: {
      requestUserInteraction: definePageAction({
        interfaceOnly: true,
        description: "Open an Admin dialog for user confirmation, user-supplied text, or verification of the signed-in administrator’s current password. Passwords never appear in tool results. If the result is pending, rediscover the page and use readUserInteraction with its interactionId after the user responds.",
        input,
        run: (args): PageActionResult => {
          expirePending();
          if (pending) return { status: "unavailable", output: { reason: "user_interaction_pending" } };
          const id = crypto.randomUUID();
          const lifetime = new AbortController();
          pending = {
            request: { ...args, id, expiresAt: Date.now() + lifetimeMs, signal: lifetime.signal },
            lifetime,
            timer: setTimeout(() => finish(id, { status: "expired" }), lifetimeMs),
          };
          notify();
          return { status: "awaiting_confirmation", output: { interactionId: id, expiresInSeconds: lifetimeMs / 1000 } };
        },
      }),
      readUserInteraction: definePageAction({
        readOnly: true,
        description: "Read a user interaction using its interactionId. Returns only the user’s confirmation, explicitly submitted text, or password verification status. An awaiting result still needs user input.",
        input: z.strictObject({ interactionId: z.uuid() }),
        run: ({ interactionId }) => readReceipt(interactionId),
      }),
    },
  };
}
