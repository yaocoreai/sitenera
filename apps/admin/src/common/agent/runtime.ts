import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import type {
  AssistantBrowserToolResult,
  AssistantChatInput,
  AssistantJson,
  AssistantJsonObject,
  AssistantPageAction,
  AssistantSelection,
} from "@admin/api/modules/ai";
import type { AdminAgentRoute, AgentPage } from "./pages.ts";
import { ignoreOptionalAdminChunkFailure } from "../app/chunk-recovery.ts";

type Page = NonNullable<AssistantChatInput["page"]>;
export const pageActionEffects = ["read", "interface", "unclassified"] as const;
export type PageActionEffect = (typeof pageActionEffects)[number];
export type AgentActionEffect = PageActionEffect | "draft" | "commit";
export type AgentActionOutcome = "requested" | "applied_to_draft" | "unchanged";

export type PageActionResult = Readonly<{
  status: Extract<AssistantBrowserToolResult["status"], "ok" | "unavailable" | "awaiting_confirmation" | "failed">;
  output?: AssistantJson;
  followQuery?: string;
  readBackControl?: { formId: string; formPath?: string; field: string; expected: AssistantJson };
  outcome?: AgentActionOutcome;
}>;

type PageAction = AssistantPageAction & Readonly<{
  readOnly?: true;
  interfaceOnly?: true;
  completesOnComponentClose?: true;
  execute: (args: AssistantJsonObject, signal: AbortSignal, onStart?: () => void) => Promise<PageActionResult | { status: "invalid_args" }>;
}>;

export type PageAgent = Readonly<{
  context: AssistantJsonObject;
  actions: Readonly<Record<string, PageAction>>;
  selection?: AssistantSelection;
}>;

export type PageAgentRegistration = Readonly<{
  read: (page: Page) => PageAgent | undefined;
  readSnapshot?: (page: Page) => Pick<PageAgent, "context" | "selection"> | undefined;
  readAction?: (page: Page, name: string) => PageAgent["actions"][string] | undefined;
  signal: AbortSignal;
}>;

export type AgentContextFactory = (state: never) => PageAgent;
export const PageAgentFactoryContext = createContext<AgentContextFactory | undefined>(undefined);
export const PageAgentContext = createContext<((registration: PageAgentRegistration) => () => void) | null>(null);

type AgentLoader = AdminAgentRoute["loadAgent"];
type LoadedPageAgent = Readonly<{ agent: AgentPage; createContext?: AgentContextFactory }>;

export async function loadPageAgent(
  loadAgent: AgentLoader,
  signal: AbortSignal,
  publish: (loaded: LoadedPageAgent) => void,
) {
  if (signal.aborted) return;
  try {
    const agent = await loadAgent();
    if (!agent || signal.aborted) return;
    publish({ agent });
    const createContext = await agent.loadContext?.();
    if (createContext && !signal.aborted) publish({ agent, createContext });
  } catch (error) {
    ignoreOptionalAdminChunkFailure(error);
    if (!signal.aborted) console.warn("Failed to load the Admin page agent", error);
  }
}

export function useRoutePageAgent(loadAgent: AgentLoader | undefined) {
  const [loaded, setLoaded] = useState<{ loader: AgentLoader; value: LoadedPageAgent }>();
  useEffect(() => {
    if (!loadAgent) return;
    const controller = new AbortController();
    void loadPageAgent(loadAgent, controller.signal, (value) => setLoaded({ loader: loadAgent, value }));
    return () => controller.abort();
  }, [loadAgent]);
  return loaded?.loader === loadAgent ? loaded?.value : undefined;
}

type PageActionDefinition<Input> = {
  readOnly?: true;
  interfaceOnly?: true;
  effect?: "draft" | "commit";
  title?: string;
  description: string;
  input: z.ZodType<Input>;
  output?: z.ZodType;
  run: (args: Input, signal: AbortSignal) => PageActionResult | Promise<PageActionResult>;
};

function pageActionContract<Input>(definition: Omit<PageActionDefinition<Input>, "run">): Omit<PageAction, "execute"> {
  return {
    title: definition.title,
    description: definition.description,
    effect: definition.effect ?? (definition.readOnly ? "read" : definition.interfaceOnly ? "interface" : "unclassified"),
    readOnly: definition.readOnly,
    interfaceOnly: definition.interfaceOnly,
    inputSchema: z.toJSONSchema(definition.input, { io: "input" }) as AssistantJsonObject,
    ...(definition.output ? { outputSchema: z.toJSONSchema(definition.output, { io: "output" }) as AssistantJsonObject } : {}),
  };
}

export function definePageAction<Input>(definition: PageActionDefinition<Input>): PageAction {
  return bindPageAction(definition, pageActionContract(definition));
}

export function preparePageAction<Input>(definition: Omit<PageActionDefinition<Input>, "run">) {
  const contract = pageActionContract(definition);
  return (run: PageActionDefinition<Input>["run"]): PageAction => bindPageAction({ ...definition, run }, contract);
}

function bindPageAction<Input>(definition: PageActionDefinition<Input>, contract: Omit<PageAction, "execute">): PageAction {
  return {
    ...contract,
    async execute(args, signal, onStart) {
      const parsed = definition.input.safeParse(args);
      if (!parsed.success) return { status: "invalid_args" };
      if (signal.aborted) return { status: "unavailable" };
      onStart?.();
      const result = await definition.run(parsed.data, signal);
      if (definition.output && result.status === "ok" && !definition.output.safeParse(result.output).success) {
        return { status: "failed", output: { reason: "action_output_invalid" } };
      }
      return result;
    },
  };
}

export function defineClosingPageAction<Input>(definition: {
  description: string;
  input: z.ZodType<Input>;
  run: (args: Input, signal: AbortSignal) => PageActionResult | Promise<PageActionResult>;
}): PageAction {
  return { ...definePageAction({ ...definition, interfaceOnly: true }), completesOnComponentClose: true };
}

export function usePageAgent<State>(read: (page: Page) => State | undefined) {
  const register = useContext(PageAgentContext);
  const factory = useContext(PageAgentFactoryContext);
  const reader = useRef(read);
  useLayoutEffect(() => {
    reader.current = read;
  }, [read]);
  useLayoutEffect(() => {
    if (!register || !factory) return;
    const controller = new AbortController();
    const unregister = register({
      read(page) {
        const state = reader.current(page);
        return state === undefined ? undefined : factory(state as never);
      },
      signal: controller.signal,
    });
    return () => {
      controller.abort();
      unregister();
    };
  }, [factory, register]);
}
