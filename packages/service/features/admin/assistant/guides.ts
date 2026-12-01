import { readServiceOrigins } from "@platform/environment/read.ts";
import type { AIReferenceReader, AssistantGuideIssue } from "../../../common/ai/contracts.ts";
import type { AppContext } from "../../../common/app/context.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";

const purpose = "admin.assistant.guide";
const lifetime = 30_000;
export const assistantGuideSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const indexSlug = "index";
type GuideTicketHost = Pick<AppContext, "crypto" | "platform">;
type GuideResult =
  | { status: "available"; slug: string; text: string; truncated: boolean }
  | { status: "unavailable"; slug?: string; reason?: AssistantGuideIssue };

export function readAdminAssistantGuideOrigin(ctx: RequestContext): string | undefined {
  const origin = ctx.headers.get("origin");
  const serviceOrigins = readServiceOrigins(ctx.app.platform.environment);
  return origin && serviceOrigins.slice(1).includes(origin) ? origin : undefined;
}

export async function issueAssistantGuideTicket(app: GuideTicketHost, slug: string, now = Date.now()) {
  const issuer = readServiceOrigins(app.platform.environment)[0];
  if (!issuer) throw new Error("Service origin is required for Admin guide tickets");
  return "adg-" + await (await app.crypto()).encrypt(JSON.stringify({ issuer, slug, expiresAt: now + lifetime }), purpose);
}

export async function verifyAssistantGuideTicket(app: GuideTicketHost, slug: string, ticket: string, now = Date.now()) {
  if (!assistantGuideSlug.test(slug) || !ticket.startsWith("adg-")) return false;
  try {
    const issuer = readServiceOrigins(app.platform.environment)[0];
    const claim = JSON.parse(await (await app.crypto()).decrypt(ticket.slice(4), purpose)) as {
      issuer?: unknown;
      slug?: unknown;
      expiresAt?: unknown;
    } | null;
    return Boolean(issuer) && claim?.issuer === issuer && claim?.slug === slug && typeof claim.expiresAt === "number" &&
      claim.expiresAt > now && claim.expiresAt <= now + lifetime;
  } catch {
    return false;
  }
}

const validator = defineValidator((schema) => ({
  verify: schema.object({
    slug: schema.string().min(1).max(128),
    ticket: schema.string().min(1).max(1024),
  }),
}));

export async function checkAdminAssistantGuide(ctx: RequestContext) {
  const { slug, ticket } = ctx.parse(validator.verify, ctx.body ?? {}, "body");
  if (!await verifyAssistantGuideTicket(ctx.app, slug, ticket)) {
    ctx.fail(404, "assistant_guide_not_found", "Guide not found");
  }
  return ctx.empty(204);
}

export async function prepareAdminAssistantReference(ctx: RequestContext, origin: string | undefined, slug: string | undefined, signal: AbortSignal): Promise<{
  index: GuideResult;
  currentGuide: GuideResult;
  readReference?: AIReferenceReader;
}> {
  if (!origin) return {
    index: { status: "unavailable", reason: "origin_unconfigured" },
    currentGuide: { status: "unavailable", reason: "origin_unconfigured" },
  };
  const [index, currentGuide] = await Promise.all([
    readAssistantGuide(ctx.app, origin, indexSlug, signal),
    slug && assistantGuideSlug.test(slug)
      ? readAssistantGuide(ctx.app, origin, slug, signal)
      : { status: "unavailable" } as const,
  ]);
  if (currentGuide.status !== "available" || currentGuide.truncated || currentGuide.slug === indexSlug) return { index, currentGuide };
  return {
    index,
    currentGuide,
    readReference: (key) => key === currentGuide.slug ? currentGuide : undefined,
  };
}

export async function readAssistantGuide(app: GuideTicketHost, origin: string, slug: string, signal?: AbortSignal): Promise<GuideResult> {
  try {
    const ticket = await issueAssistantGuideTicket(app, slug);
    const timeout = AbortSignal.timeout(6_000);
    const response = await fetch(new URL(`/llms/assistant/${slug}.txt`, origin), {
      headers: { Authorization: `Bearer ${ticket}` },
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { status: "unavailable", slug, reason: response.status === 404 ? "guide_404" : "guide_http_error" };
    }
    if (!response.body || response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "text/plain") {
      await response.body?.cancel();
      return { status: "unavailable", slug, reason: "invalid_document" };
    }
    const { text, truncated } = await readGuideBody(response.body);
    if (!text.trim()) return { status: "unavailable", slug, reason: "invalid_document" };
    return { status: "available", slug, text, truncated };
  } catch {
    return { status: "unavailable", slug, reason: "guide_request_failed" };
  }
}

async function readGuideBody(body: ReadableStream<Uint8Array>) {
  const limit = 96 * 1024;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let remaining = limit;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return { text: text + decoder.decode(), truncated: false };
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      if (value.byteLength > remaining) {
        await reader.cancel();
        return { text, truncated: true };
      }
      remaining -= value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}
