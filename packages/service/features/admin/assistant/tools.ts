import { s } from "@platform/schema/index.ts";
import { defineAITool, type AIPageToolRequest } from "../../../common/ai/contracts.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { defineAIModule } from "../../../common/ai/service.ts";
import { adminAssistantAgent } from "./agent.ts";
import { adminAssistantApiCall, adminAssistantApiDescribe } from "./api.ts";
import { assistantGuideSlug, readAssistantGuide } from "./guides.ts";
import { pageActionArgsLimit } from "./page-action-args.mjs";

export const adminAssistantChatToolKeys = [
  "admin.assistant.guide", "admin.assistant.context", adminAssistantApiDescribe.key, adminAssistantApiCall.key,
] as const;
export const adminAssistantToolKeys = ["admin.assistant.page", "admin.assistant.selection", ...adminAssistantChatToolKeys] as const;

const page = defineAITool({
  key: adminAssistantToolKeys[0],
  description: "Read the current Admin page and feature guide identifier. Takes no arguments. Check the status or source: a browser result is current, a snapshot was captured when the question was sent, and unavailable is not a confirmed page.",
  input: s.object({}),
  create() {
    return async (_input, { agent, context, readClientTool }) => {
      if (agent !== adminAssistantAgent) return { status: "unavailable" };
      if (readClientTool) return readClientTool("page");
      return { source: "snapshot", page: context?.page ?? null };
    };
  },
});

const selection = defineAITool({
  key: adminAssistantToolKeys[1],
  description: "Read the CMS entry IDs currently selected or being edited. Takes no arguments. A browser response can report page_changed or unavailable. A snapshot was captured when the question was sent. An empty entryIds list means nothing was selected. selectedCount can exceed the number of IDs.",
  input: s.object({}),
  create() {
    return async (_input, { agent, context, readClientTool }) => {
      if (agent !== adminAssistantAgent) return { status: "unavailable" };
      if (readClientTool) return readClientTool("selection");
      return context?.selection ? { source: "snapshot", selection: context.selection } : { status: "unavailable" };
    };
  },
});

const guide = defineAITool({
  key: adminAssistantChatToolKeys[0],
  description: "Read a protected Admin feature guide when the available guides do not cover the question or the operator explicitly asks to use this tool. Pass the known slug, or omit it to look up the current page's guide. Use slug index to reload the guide directory. A snapshot source identifies the page at question time. If the browser reports page_changed, decide which page the question concerns before supplying a slug.",
  input: s.object({ slug: s.string().min(1).max(128).pattern(assistantGuideSlug).optional() }),
  create(app) {
    return async (value, { agent, context, readClientTool, readReference, signal }) => {
      if (agent !== adminAssistantAgent || typeof context?.guideOrigin !== "string") {
        return { status: "unavailable" };
      }
      const requested = (value as { slug?: string }).slug;
      const snapshot = context.page as { guideSlug?: unknown } | undefined;
      let slug = requested ?? snapshot?.guideSlug;
      let source = requested === undefined && !readClientTool ? "snapshot" as const : undefined;
      if (requested === undefined && readClientTool) {
        const live = await readClientTool("page") as {
          status?: unknown;
          page?: { guideSlug?: unknown } | null;
        } | null;
        signal?.throwIfAborted();
        if (live?.status === "page_changed") return { status: "page_changed", page: live.page ?? null };
        if (live?.status === "ok") slug = live.page?.guideSlug;
        else if (live?.status === "unavailable" && slug) source = "snapshot";
        else slug = undefined;
      }
      if (typeof slug !== "string" || slug.length > 128 || !assistantGuideSlug.test(slug)) {
        return { status: "unavailable" };
      }
      const result = readReference?.(slug) ??
        await readAssistantGuide(app as Pick<AppContext, "crypto" | "platform">, context.guideOrigin, slug, signal);
      return source ? { ...result, source } : result;
    };
  },
});

const pageContext = defineAITool({
  key: adminAssistantChatToolKeys[1],
  description: "Read live Admin page context and available actions with op read. Use op execute with the scope from read, the listed action name, and JSON args matching inputSchema. Actions marked readOnly can be used to answer questions; other actions require a user request.",
  input: s.object({
    op: s.enum(["read", "execute"] as const),
    scope: s.string().uuid().optional(),
    action: s.string().min(1).max(64).optional(),
    args: s.record(s.string(), s.json()).optional(),
  }),
  create() {
    return async (value, { agent, context, readClientTool }) => {
      if (agent !== adminAssistantAgent) return { status: "unavailable" };
      const { op, scope, action, args } = value as Partial<Omit<Extract<AIPageToolRequest, { op: "execute" }>, "op">> & { op: "read" | "execute" };
      if (op === "read") {
        if (scope || action || args) return { status: "invalid_args" };
        if (readClientTool) return readClientTool("context", { op });
        return context?.page ? { status: "ok", source: "snapshot", page: context.page, context: context.pageContext ?? null, actions: {} } : { status: "unavailable" };
      }
      if (!scope || !action || !args) return { status: "invalid_args" };
      const maximum = pageActionArgsLimit(action);
      if (JSON.stringify(args).length > maximum) return { status: "invalid_args", reason: "action_args_too_large", maximum };
      return readClientTool ? readClientTool("context", { op: "execute", scope, action, args }) : { status: "unavailable" };
    };
  },
});

export const adminAssistantTools = defineAIModule("admin", adminAssistantToolKeys, async () => ({
  tools: [page, selection, guide, pageContext, adminAssistantApiDescribe, adminAssistantApiCall],
}));
