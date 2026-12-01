import { createContext } from "react";
import { z } from "zod";
import { HttpError } from "../../api/http/error.ts";
import type { AssistantJson, AssistantJsonObject } from "../../api/modules/ai.ts";
import { takeAgentResultPage } from "./result-page.ts";
import { definePageAction } from "./runtime.ts";

export type OperationIssue = { tab?: string; field?: string; message: string; code?: string };
export const operationOutcomes = ["running", "saved", "no_changes", "validation_failed", "awaiting_confirmation",
  "cancelled", "rejected", "accepted", "partial", "outcome_unknown"] as const;
export type OperationOutcome = (typeof operationOutcomes)[number];
const terminalReceipts = new WeakSet<object>();

export function isTerminalOperationReceipt(output: AssistantJson | undefined) {
  return Boolean(output && typeof output === "object" && terminalReceipts.has(output));
}
export type OperationResult = {
  outcome: OperationOutcome;
  issues?: readonly OperationIssue[];
  data?: AssistantJsonObject;
};

export type OperationDescriptor = {
  name: string;
  description: string;
  target: AssistantJsonObject;
  affects: string;
  changedSections?: readonly string[];
};

export type OperationControl = {
  signal?: AbortSignal;
  isCurrent(): boolean;
  report(result: OperationResult): void;
};

function receiptOutput(operationId: string, descriptor: OperationDescriptor, result: OperationResult) {
  return {
    operationId,
    action: descriptor.name,
    target: descriptor.target,
    affects: descriptor.affects,
    ...(descriptor.changedSections ? { changedSections: descriptor.changedSections } : {}),
    ...result,
  };
}

function paginateResources(receipt: ReturnType<typeof receiptOutput>, offset = 0) {
  const data = receipt.data;
  if (!data || !Array.isArray(data.resources)) return receipt;
  const resources = takeAgentResultPage(data.resources, offset, 20, 24_000);
  return { ...receipt, data: {
    ...data, resources: resources.items,
    resourceOffset: offset, nextResourceOffset: resources.nextOffset,
  } };
}

export function createOperationJournal() {
  const receipts = new Map<string, ReturnType<typeof receiptOutput>>();
  return {
    start(descriptor: OperationDescriptor) {
      const id = crypto.randomUUID();
      let latest: OperationResult | undefined;
      return {
        get latest() { return latest; },
        report(result: OperationResult) {
          latest = result;
          receipts.set(id, receiptOutput(id, descriptor, result));
          if (receipts.size > 24) receipts.delete(receipts.keys().next().value!);
        },
        output(result: OperationResult) {
          const output = paginateResources(receiptOutput(id, descriptor, result));
          if (latest === result && result.outcome !== "running" && result.outcome !== "awaiting_confirmation") {
            terminalReceipts.add(output);
          }
          return output;
        },
      };
    },
    lookup: definePageAction({
      readOnly: true,
      description: "Read an Admin operation by ID or omit the ID for the latest. Use recent for operation IDs and nextResourceOffset to continue a resource result.",
      input: z.strictObject({ operationId: z.uuid().optional(), recent: z.boolean().optional(), resourceOffset: z.number().int().min(0).optional() }),
      run: ({ operationId, recent, resourceOffset }) => {
        if (recent && !operationId) return { status: "ok", output: {
          operations: [...receipts.values()].slice(-8).reverse().map(({ operationId, target, action, outcome }) => ({ operationId, target, action, outcome })),
        } };
        const receipt = operationId ? receipts.get(operationId) : [...receipts.values()].at(-1);
        return receipt ? { status: "ok", output: paginateResources(receipt, resourceOffset) } : { status: "unavailable" };
      },
    }),
  };
}

export const OperationJournalContext = createContext<ReturnType<typeof createOperationJournal> | null>(null);

export function operationFailure(error: unknown, writeStarted = true): OperationResult {
  if (error instanceof HttpError) {
    const uncertainResponse = error.kind === "unknown" && (error.status === undefined || error.status === 408 || error.status < 400);
    const unknown = writeStarted && (error.kind === "network" || error.kind === "timeout" || error.kind === "server" || uncertainResponse);
    const messages: Partial<Record<HttpError["kind"], string>> = {
      unauthorized: "The session is no longer authorized.",
      forbidden: "You do not have permission to perform this operation.",
      conflict: "The service detected a conflict. Read the latest record before submitting again.",
      validation: "The service rejected the submitted values.",
      rate_limited: "The service is limiting requests.",
      not_found: "The target record was not found.",
    };
    return {
      outcome: unknown ? "outcome_unknown" : "rejected",
      issues: [{
        code: error.kind,
        message: unknown ? "The service did not confirm the write." : messages[error.kind] ?? "The service request failed.",
      }],
      data: {
        ...(error.code === undefined ? {} : { serviceCode: String(error.code).slice(0, 120) }),
        ...(error.requestId ? { requestId: error.requestId.slice(0, 120) } : {}),
      },
    };
  }
  return {
    outcome: writeStarted ? "outcome_unknown" : "rejected",
    issues: [{ message: writeStarted ? "The write could not be verified." : "The operation could not start." }],
  };
}
