import type { JsonValue } from "@platform/schema/index.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { s } from "@platform/schema/index.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { appAI } from "@service/app/ai.ts";
import { adminAssistantToolKeys } from "@service/features/admin/assistant/tools.ts";
import { commonAIToolKeys } from "@service/common/ai/tools/index.ts";
import { agentConfigKey } from "@service/common/ai/override.ts";
import { cmsAIToolKeys } from "@service/features/cms/ai/index.ts";
import { chatToolInstructions } from "@service/features/chat/ai.ts";
import { readAdminChatSettings, writeAdminChatSettings } from "@service/features/chat/service.ts";
import {
  AIAgentDisabledError,
  AIError,
  AIMaxStepsError,
  AINotConfiguredError,
  AIProviderDisabledError,
  createAIService,
  defineAIAgent,
  defineAIModule,
  defineAIProvider,
  defineAIRegistry,
  defineAIRunHook,
  defineAITool,
  type AILanguageProviderFactory,
  type AIRunResult,
} from "@service/common/ai/index.ts";
import { createAI } from "@service/common/ai/capability.ts";
import { aiTables } from "@service/common/ai/tables.ts";
import { createAIUsageStore } from "@service/common/ai/usage.ts";
import type { AI, AIRunInput } from "@service/common/ai/contracts.ts";
import { createVercelAIProviderFactory, readRunSteps } from "@service/common/ai/providers/vercel-ai-sdk.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { translationAgent } from "@service/common/translation/agent.ts";
import { seoGenerateAgent } from "@service/features/cms/seo/agent.ts";
import { generateTranslation } from "@service/common/translation/generate.ts";
import { runTranslateKey } from "@service/common/translation/run.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { translationTables } from "@service/common/translation/tables.ts";

type RecordedCall = Readonly<{
  apiKey?: string;
  modelId: string;
  baseUrl?: string;
  protocol: string;
  system: string;
  prompt?: string;
  tools: readonly string[];
  descriptions: readonly string[];
}>;

function configOf(records: Record<string, { value: JsonValue; visibility?: "private" | "public" }>) {
  const present = (key: string, value: JsonValue, visibility: "private" | "public" = "private") => ({
    key,
    value,
    encoding: "json-row" as const,
    visibility,
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return {
    async get(key: string) {
      const record = records[key];
      if (!record) return undefined;
      return present(key, record.value, record.visibility ?? "private");
    },
    async set(key: string, input: { value: JsonValue; visibility?: "private" | "public" }) {
      records[key] = { value: input.value, visibility: input.visibility ?? "private" };
      return present(key, input.value, input.visibility ?? "private");
    },
    async delete(key: string) {
      if (!records[key]) return false;
      delete records[key];
      return true;
    },
  };
}

function provider(calls: RecordedCall[], text = "ok"): AILanguageProviderFactory {
  return {
    create(resolved) {
      return {
        async generateText(input) {
          calls.push({
            apiKey: resolved.apiKey,
            modelId: resolved.modelId,
            baseUrl: resolved.baseUrl,
            protocol: resolved.protocol,
            system: input.system,
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            tools: input.tools.map((tool) => tool.name),
            descriptions: input.tools.map((tool) => tool.description),
          });
          for (const tool of input.tools) {
            if (tool.key === "fixture.echo") await tool.execute({ url: "https://example.com" }, {});
          }
          const body = input.prompt?.startsWith("{") ? input.prompt : text;
          return {
            text: body,
            model: resolved.modelId,
            finishReason: "stop",
            usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
          };
        },
      };
    },
  };
}

function echoTool(marks: string[]) {
  return defineAITool({
    key: "fixture.echo",
    description: "Echo a URL",
    input: s.object({
      url: s.string().trim().min(1).max(2048),
    }),
    create(app) {
      return async (input) => {
        const host = app as { mark?(value: string): void };
        host.mark?.("tool");
        const url = (input as { url: string }).url;
        marks.push(url);
        return { url };
      };
    },
  });
}

function registry() {
  const marks: string[] = [];
  const defined = defineAIRegistry({
    providers: [
      defineAIProvider({
        key: "default",
        protocol: "openai",
        apiKey: "code-key",
        enabled: true,
      }),
    ],
    agents: [
      defineAIAgent({
        key: "fixture.read",
        instructions: "Read the page.",
        provider: "default",
        modelId: "gpt-code",
        tools: ["fixture.echo"],
        maxSteps: 2,
        output: "text",
      }),
      defineAIAgent({
        key: "fixture.other",
        instructions: "Also read.",
        provider: "default",
        modelId: "gpt-code",
        tools: ["fixture.echo"],
        output: "text",
      }),
      defineAIAgent({
        key: "fixture.plain",
        instructions: "No tools.",
        provider: "default",
        modelId: "gpt-code",
        tools: [],
        output: "json",
      }),
    ],
    toolModules: [
      defineAIModule("fixture", ["fixture.echo"], async () => ({ tools: [echoTool(marks)] })),
    ],
    hooks: [],
  });
  return { registry: defined, marks };
}

test("a bare Anthropic code address is shown as the versioned default", async () => {
  const ai = createAIService({
    app: {},
    registry: defineAIRegistry({
      providers: [
        defineAIProvider({
          key: "default",
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com/",
          enabled: true,
        }),
      ],
      agents: [],
      toolModules: [],
      hooks: [],
    }),
    async getConfig() {
      return {
        async get() {
          return undefined;
        },
        async set() {
          throw new Error("unused");
        },
        async delete() {
          return false;
        },
      };
    },
    providers: { create: () => { throw new Error("unused"); } },
  });
  const provider = (await ai.describe()).providers.find((item) => item.key === "default");
  assert.equal(provider?.baseUrl, "https://api.anthropic.com/v1");
  assert.equal(provider?.defaults.baseUrl, "https://api.anthropic.com/v1");
  assert.equal(provider?.overridden, false);
});

test("app AI registry configures each built-in agent and its tools", () => {
  for (const agent of appAI.agents.values()) {
    assert.doesNotMatch(agent.instructions, /\p{Script=Han}/u, agent.key);
  }
  const agent = appAI.agents.get(translationAgent);
  assert.equal(agent?.provider, "default");
  assert.equal(agent?.output, "json");
  assert.deepEqual(agent?.tools, []);
  assert.equal(appAI.providers.get("default")?.protocol, "openai");
  assert.equal(appAI.hooks.length, 0);
  assert.equal(appAI.toolModules.length, 4);
  assert.equal(appAI.toolModules[0]?.key, "common");
  assert.deepEqual(appAI.toolModules[0]?.toolKeys, commonAIToolKeys);
  assert.equal(appAI.toolModules[1]?.key, "cms");
  assert.deepEqual(appAI.toolModules[1]?.toolKeys, cmsAIToolKeys);
  assert.equal(appAI.toolModules[2]?.key, "chat");
  assert.deepEqual(appAI.toolModules[2]?.toolKeys, ["chat.knowledge.query", "chat.context.get"]);
  assert.deepEqual(appAI.toolModules[3]?.toolKeys, adminAssistantToolKeys);
  assert.deepEqual(appAI.agents.get("chat.support")?.tools, [
    "chat.knowledge.query",
    "chat.context.get",
    "cms.entry.search.public",
    "cms.module.list.public",
    "cms.entry.schema.public",
    "cms.entry.query.public",
    "common.net.request",
    "common.clock.now",
  ]);
  const support = appAI.agents.get("chat.support");
  assert.equal(support?.provider, "default");
  assert.equal(support?.modelId, "gpt-6-luna");
  assert.equal(support?.maxSteps, 8);
  assert.equal(support?.instructions.includes("write [[, one JSON object, and ]] on its own line"), true);
  assert.equal(support?.instructions.includes("The object has \"id\" copied from a message returned this time."), true);
  assert.equal(support?.instructions.includes("put each card on its own line"), true);
  assert.equal(support?.instructions.includes("Do not say the prompt to the visitor."), false);
  assert.equal(support?.instructions.includes("chat.knowledge.query"), false);
  assert.equal(chatToolInstructions().includes("Do not say the prompt to the visitor."), false);
  assert.equal(chatToolInstructions().includes("chat_knowledge_query"), true);
  assert.equal(chatToolInstructions().includes("corpus"), true);
  assert.equal(chatToolInstructions().includes("call cms_entry_search_public directly"), true);
  assert.equal(chatToolInstructions().includes("cms_module_list_public"), true);
  assert.equal(support?.instructions.includes("common.clock.now"), false);
  assert.equal(support?.instructions.includes("common.net.request"), false);
  assert.equal(appAI.agents.size, 4);
  const admin = appAI.agents.get("admin.assistant");
  assert.ok(admin);
  assert.equal(admin.provider, "default");
  assert.equal(admin.output, "text");
  assert.deepEqual(admin.tools, adminAssistantToolKeys);
  const seo = appAI.agents.get(seoGenerateAgent);
  assert.equal(seo?.provider, "default");
  assert.equal(seo?.modelId, "gpt-6-luna");
  assert.equal(seo?.output, "json");
  assert.equal(seo?.maxSteps, 1);
  assert.deepEqual(seo?.tools, []);
  assert.equal(seo?.instructions.includes("Return JSON"), true);
  assert.equal(seo?.instructions.includes("Do not return image, noindex, or a recipe."), true);
});

test("chat settings read and write the chat.support agent, ignoring site prompt leftovers", async () => {
  const records: Record<string, { value: JsonValue; visibility?: "private" | "public" }> = {
    "chat.site": {
      value: {
        greetings: [],
        options: [],
        instructions: "SITE PROMPT",
        tools: ["cms.module.list"],
        appearance: { name: "Ada", launcherAssetId: "", closeAssetId: "", avatarAssetId: "" },
      },
    },
  };
  const ai = createAIService({
    app: {},
    registry: appAI,
    getConfig: async () => configOf(records),
    providers: { create: () => { throw new Error("unused"); } },
  });
  const config = configOf(records);
  const code = appAI.agents.get("chat.support");
  assert.ok(code);
  const read = await readAdminChatSettings(config, "site-1", ai);
  assert.equal(read.instructions, code.instructions);
  assert.equal(read.instructions.includes("SITE PROMPT"), false);
  assert.equal(read.provider, code.provider);
  assert.equal(read.modelId, code.modelId);
  assert.equal(read.maxSteps, code.maxSteps);
  assert.deepEqual(read.tools, [...code.tools]);
  assert.ok(read.tools.length > 0 && read.tools.length <= 32);
  for (const key of read.tools) {
    assert.equal(read.availableTools.some((tool) => tool.key === key), true);
  }
  assert.equal(read.tools.includes("cms.module.list"), false);
  assert.equal("appearance" in read, false);
  assert.deepEqual(read.providers.map((provider) => provider.key).sort(), [...appAI.providers.keys()].sort());
  assert.ok(read.availableTools.some((tool) => tool.key === "chat.knowledge.query" && tool.description.length > 0));
  await ai.updateAgent({
    key: code.key,
    instructions: code.instructions,
    provider: code.provider,
    modelId: code.modelId,
    tools: [...code.tools],
    maxSteps: code.maxSteps,
    enabled: true,
    temperature: 0.4,
    maxOutputTokens: null,
  });
  const saved = await writeAdminChatSettings(config, "site-1", {
    instructions: "Answer briefly.",
    provider: "default",
    modelId: "gpt-test",
    tools: ["chat.knowledge.query", "common.clock.now"],
    maxSteps: 3,
  }, ai);
  assert.equal(saved.instructions, "Answer briefly.");
  assert.equal(saved.provider, "default");
  assert.equal(saved.modelId, "gpt-test");
  assert.equal(saved.maxSteps, 3);
  assert.deepEqual(saved.tools, ["chat.knowledge.query", "common.clock.now"]);
  assert.equal("appearance" in saved, false);
  assert.deepEqual(records[agentConfigKey("chat.support")]?.value, {
    instructions: "Answer briefly.",
    modelId: "gpt-test",
    tools: ["chat.knowledge.query", "common.clock.now"],
    maxSteps: 3,
    temperature: 0.4,
  });
  const site = records["chat.site"]?.value as { instructions?: string; tools?: readonly string[] };
  assert.equal(site.instructions, "SITE PROMPT");
  assert.deepEqual(site.tools, ["cms.module.list"]);
  const again = await readAdminChatSettings(config, "site-1", ai);
  assert.equal(again.instructions, "Answer briefly.");
  assert.equal(again.modelId, "gpt-test");
  assert.equal(again.maxSteps, 3);
  assert.deepEqual(again.tools, ["chat.knowledge.query", "common.clock.now"]);
  const contextId = "44444444-4444-4444-8444-444444444444";
  const withContext = await writeAdminChatSettings(config, "site-1", {
    context: [{ id: contextId }],
    formEmail: { enabled: true, recipient: "ops@example.com" },
  }, ai);
  assert.deepEqual(withContext.context, [{ id: contextId }]);
  assert.deepEqual(withContext.greetings, []);
  const kept = await writeAdminChatSettings(config, "site-1", { greetings: [] }, ai);
  assert.deepEqual(kept.context, [{ id: contextId }]);
  assert.deepEqual(kept.formEmail, { enabled: true, recipient: "ops@example.com" });
  assert.equal("prompt" in kept, false);
  assert.equal(kept.instructions, "Answer briefly.");
});

test("translation agent keeps a previous string only when it already matches the current source", () => {
  const agent = appAI.agents.get(translationAgent);
  assert.match(agent?.instructions ?? "", /reuse a translated sentence verbatim only if it accurately and completely expresses the current sentence/);
  assert.match(agent?.instructions ?? "", /Translate new or changed text from value and discard obsolete wording/);
});

test("run uses code defaults, config overrides, and shared tools", async () => {
  const calls: RecordedCall[] = [];
  const { registry: defined, marks } = registry();
  const seen: string[] = [];
  const withHook = defineAIRegistry({
    providers: [...defined.providers.values()],
    agents: [...defined.agents.values()],
    toolModules: defined.toolModules,
    hooks: [
      defineAIRunHook({
        key: "fixture.record",
        agents: ["fixture.read"],
        create(app) {
          return async (turn) => {
            const host = app as { ai?: () => Promise<unknown> };
            await assert.rejects(() => host.ai!(), /cannot call app\.ai/);
            seen.push(`${turn.agent}:${turn.context?.conversationId}:${turn.result?.text}`);
          };
        },
      }),
    ],
  });
  const records: Record<string, { value: JsonValue; visibility?: "private" | "public" }> = {};
  const ai = createAIService({
    app: { mark: (value: string) => marks.push(value) },
    registry: withHook,
    getConfig: async () => configOf(records),
    providers: provider(calls, "done"),
  });
  const first = await ai.run({
    agent: "fixture.read",
    prompt: "fetch",
    context: { conversationId: "conv-1" },
  });
  assert.equal(first.text, "done");
  assert.equal(first.usage.totalTokens, 5);
  assert.deepEqual(marks, ["tool", "https://example.com"]);
  assert.deepEqual(seen, ["fixture.read:conv-1:done"]);
  assert.equal(calls[0]?.system, "Read the page.");
  assert.equal(calls[0]?.modelId, "gpt-code");
  assert.equal(calls[0]?.apiKey, "code-key");
  assert.deepEqual(calls[0]?.tools, ["fixture_echo"]);
  assert.equal(calls[0]?.baseUrl, "https://api.openai.com/v1");

  const other = await ai.run({ agent: "fixture.other", prompt: "again" });
  assert.equal(other.text, "done");
  assert.deepEqual(calls[1]?.tools, ["fixture_echo"]);
  assert.deepEqual(seen, ["fixture.read:conv-1:done"]);

  const plain = await ai.run({ agent: "fixture.plain", prompt: "{\"ok\":true}" });
  assert.deepEqual(plain.json, { ok: true });
  assert.deepEqual(calls[2]?.tools, []);

  records["ai.agent.fixture.read"] = {
    value: { instructions: "Updated prompt.", modelId: "gpt-config", tools: [] },
  };
  records["ai.provider.default"] = {
    value: { apiKey: "config-key", protocol: "anthropic", baseUrl: "https://api.anthropic.test/v1" },
  };
  await ai.run({ agent: "fixture.read", prompt: "next" });
  assert.equal(calls[3]?.system, "Updated prompt.");
  assert.equal(calls[3]?.modelId, "gpt-config");
  assert.equal(calls[3]?.apiKey, "config-key");
  assert.equal(calls[3]?.protocol, "anthropic");
  assert.equal(calls[3]?.baseUrl, "https://api.anthropic.test/v1");
  assert.deepEqual(calls[3]?.tools, []);
});

test("missing, disabled, and invalid AI configuration fail closed", async () => {
  const calls: RecordedCall[] = [];
  const defined = defineAIRegistry({
    providers: [defineAIProvider({ key: "default", protocol: "openai", enabled: true })],
    agents: [
      defineAIAgent({
        key: "fixture.plain",
        instructions: "Translate.",
        provider: "default",
        modelId: "gpt-code",
        output: "text",
      }),
    ],
  });
  const records: Record<string, { value: JsonValue; visibility?: "private" | "public" }> = {};
  const ai = createAIService({
    app: {},
    registry: defined,
    getConfig: async () => configOf(records),
    providers: provider(calls),
  });
  await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), AINotConfiguredError);
  records["ai.provider.default"] = { value: { apiKey: "secret", enabled: false } };
  await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), AIProviderDisabledError);
  await assert.rejects(() => ai.promptProvider({ modelId: "test-model", key: "default", input: "hello" }), AIProviderDisabledError);
  records["ai.provider.default"] = { value: { apiKey: "secret" }, visibility: "public" };
  await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), (error: unknown) => {
    assert.ok(error instanceof AIError);
    assert.equal(error instanceof AINotConfiguredError, false);
    return true;
  });
  records["ai.provider.default"] = { value: { apiKey: "secret" } };
  records["ai.agent.fixture.plain"] = { value: { enabled: false } };
  await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), AIAgentDisabledError);
  records["ai.agent.fixture.plain"] = { value: { tools: ["fixture.echo"] } };
  await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), /not registered/);
  records["ai.agent.fixture.plain"] = { value: { maxSteps: 2 ** 53 } };
  assert.equal((await ai.describe()).agents.find((item) => item.key === "fixture.plain")?.maxSteps, 2 ** 53);
  records["ai.agent.fixture.plain"] = { value: { maxSteps: 0 } };
  await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), /Invalid AI agent configuration/);
  delete records["ai.agent.fixture.plain"];
  records["ai.provider.default"] = { value: { apiKey: "secret", baseUrl: "https://example.com/v1?" } };
  const invalidStoredUrl = (error: unknown) => error instanceof AIError
    && !(error instanceof TypeError)
    && /Invalid AI provider baseUrl/.test(error.message);
  await assert.rejects(() => ai.describe(), invalidStoredUrl);
  await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), invalidStoredUrl);
  await assert.rejects(
    () => ai.testProvider({ key: "default", protocol: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "typed" }),
    invalidStoredUrl,
  );
  assert.equal(calls.length, 0);
});

test("an agent can be configured to call a registered tool that its code does not list", async () => {
  const calls: RecordedCall[] = [];
  const { registry: defined, marks } = registry();
  const records: Record<string, { value: JsonValue; visibility?: "private" | "public" }> = {};
  const ai = createAIService({
    app: { mark: (value: string) => marks.push(value) },
    registry: defined,
    getConfig: async () => configOf(records),
    providers: provider(calls),
  });
  const initial = await ai.describe();
  const plain = initial.agents.find((item) => item.key === "fixture.plain");
  assert.ok(plain);
  assert.deepEqual(plain.tools, []);
  assert.deepEqual(plain.allowedTools, ["fixture.echo"]);
  assert.deepEqual(initial.tools.find((item) => item.key === "fixture.echo")?.declaredBy, ["fixture.other", "fixture.read"]);
  const saved = await ai.updateAgent({
    key: plain.key,
    instructions: plain.instructions,
    provider: plain.provider,
    modelId: plain.modelId,
    tools: ["fixture.echo"],
    maxSteps: plain.maxSteps,
    enabled: plain.enabled,
    temperature: null,
    maxOutputTokens: null,
  });
  assert.deepEqual(saved.agents.find((item) => item.key === "fixture.plain")?.tools, ["fixture.echo"]);
  assert.deepEqual(saved.tools.find((item) => item.key === "fixture.echo")?.enabledOn, [
    "fixture.other",
    "fixture.plain",
    "fixture.read",
  ]);
  assert.deepEqual(saved.tools.find((item) => item.key === "fixture.echo")?.declaredBy, ["fixture.other", "fixture.read"]);
  await assert.rejects(() => ai.updateAgent({
    key: plain.key,
    instructions: plain.instructions,
    provider: plain.provider,
    modelId: plain.modelId,
    tools: ["missing.tool"],
    maxSteps: plain.maxSteps,
    enabled: plain.enabled,
    temperature: null,
    maxOutputTokens: null,
  }), /not registered/);
  const result = await ai.run({ agent: "fixture.plain", prompt: "{\"ok\":true}" });
  assert.deepEqual(result.json, { ok: true });
  assert.deepEqual(calls.at(-1)?.tools, ["fixture_echo"]);
  assert.deepEqual(marks, ["tool", "https://example.com"]);
});

test("context is passed through JSON and must stay an object", async () => {
  const seen: unknown[] = [];
  const ai = createAIService({
    app: {},
    registry: defineAIRegistry({
      providers: [defineAIProvider({ key: "default", protocol: "openai", enabled: true })],
      agents: [
        defineAIAgent({
          key: "fixture.plain",
          instructions: "Hi",
          provider: "default",
          modelId: "gpt-code",
          output: "text",
        }),
      ],
      hooks: [
        defineAIRunHook({
          key: "fixture.context",
          agents: ["fixture.plain"],
          create: () => async (turn) => {
            seen.push(turn.context);
          },
        }),
      ],
    }),
    getConfig: async () => configOf({}),
    providers: { create: () => { throw new Error("unused"); } },
  });
  await assert.rejects(
    () => ai.run({ agent: "fixture.plain", prompt: "hi", context: { title: "Harbor" } }),
    AINotConfiguredError,
  );
  assert.deepEqual(seen, [{ title: "Harbor" }]);
  await assert.rejects(
    () => ai.run({
      agent: "fixture.plain",
      prompt: "hi",
      context: new Date("2026-01-02T03:04:05.000Z") as never,
    }),
    (error: unknown) => error instanceof AIError && error.message === "AI context must be an object",
  );
  assert.deepEqual(seen, [{ title: "Harbor" }]);
  await assert.rejects(
    () => ai.run({
      agent: "fixture.plain",
      prompt: "hi",
      context: { toJSON() { return undefined; } } as never,
    }),
    (error: unknown) => error instanceof AIError && error.message === "AI context must be JSON",
  );
  assert.deepEqual(seen, [{ title: "Harbor" }]);
});

test("tool failures return to the model and hooks can fail the run", async () => {
  const { registry: defined } = registry();
  const calls: RecordedCall[] = [];
  const ai = createAIService({
    app: {},
    registry: defineAIRegistry({
      providers: [...defined.providers.values()],
      agents: [...defined.agents.values()],
      toolModules: defined.toolModules,
      hooks: [
        defineAIRunHook({
          key: "fixture.fail",
          agents: ["fixture.read"],
          create() {
            return async () => {
              throw new Error("hook failed");
            };
          },
        }),
      ],
    }),
    getConfig: async () => configOf({}),
    providers: {
      create() {
        return {
          async generateText(input) {
            calls.push({
              descriptions: input.tools.map(tool => tool.description),
              modelId: "gpt-code",
              protocol: "openai",
              system: input.system,
              tools: input.tools.map((tool) => tool.key),
            });
            const invalid = await input.tools[0]?.execute({}, {}) as { error?: unknown };
            assert.equal(typeof invalid.error, "string");
            return { text: "after tool", model: "gpt-code", finishReason: "tool-calls", usage: {} };
          },
        };
      },
    },
  });
  await assert.rejects(() => ai.run({ agent: "fixture.read", messages: [{ role: "user", content: "go" }] }), /hook failed/);
  await assert.rejects(
    () => createAIService({
      app: {},
      registry: defined,
      getConfig: async () => configOf({}),
      providers: {
        create() {
          return {
            async generateText() {
              return {
                text: "stuck",
                model: "gpt-code",
                finishReason: "tool-calls",
                usage: {},
                steps: [{
                  step: 1,
                  finishReason: "tool-calls",
                  text: "",
                  calls: [{ key: "fixture.echo", name: "fixture_echo", input: { url: "https://example.com" }, output: { echoed: true } }],
                }],
              };
            },
          };
        },
      },
    }).run({ agent: "fixture.plain", prompt: "x" }),
    (error: unknown) => error instanceof AIMaxStepsError
      && error.steps[0]?.calls[0]?.key === "fixture.echo"
      && error.message.includes("fixture.plain"),
  );
});

test("the OpenAI-compatible adapter preserves a structured stream error as its cause", async () => {
  const original = globalThis.fetch;
  const error = { message: "The upstream is busy", code: "upstream_busy" };
  globalThis.fetch = async () => new Response(`data: ${JSON.stringify({ error })}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
  try {
    const adapter = createVercelAIProviderFactory().create({
      key: "default",
      protocol: "openai-compatible",
      baseUrl: "https://api.openai.test/v1",
      apiKey: "test-key",
      enabled: true,
      modelId: "gpt-test",
    });
    await assert.rejects(async () => {
      for await (const _event of adapter.streamText!({ system: "Be brief.", prompt: "hello", tools: [], maxSteps: 1 })) {
        void _event;
      }
    }, { message: "AI stream failed", cause: error });
  } finally {
    globalThis.fetch = original;
  }
});

test("the OpenAI adapter posts the chat completion and reads the text", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    assert.equal(url, "https://api.openai.test/v1/chat/completions");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "gpt-test");
    assert.equal(body.messages.at(-1).content, "hello");
    if (body.stream) {
      const chunk = { id: "stream-test", created: 1, model: "gpt-test", choices: [
        { index: 0, delta: { role: "assistant", content: "world" }, finish_reason: "stop" },
      ] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    }
    return new Response(JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 0,
      model: "gpt-test",
      choices: [{
        index: 0,
        message: { role: "assistant", content: "world" },
        finish_reason: "stop",
      }],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createVercelAIProviderFactory().create({
      key: "default",
      protocol: "openai",
      baseUrl: "https://api.openai.test/v1",
      apiKey: "test-key",
      enabled: true,
      modelId: "gpt-test",
    });
    const input = {
      system: "Be brief.",
      prompt: "hello",
      tools: [],
      maxSteps: 1,
    };
    const result = await adapter.generateText(input);
    assert.equal(result.text, "world");
    assert.equal(result.model, "gpt-test");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.usage.totalTokens, 7);
    assert.equal(result.steps?.length, 1);
    assert.equal(result.steps?.[0]?.finishReason, "stop");
    assert.equal(result.steps?.[0]?.text, "world");
    assert.deepEqual(result.steps?.[0]?.calls, []);
    const progress: string[] = [];
    const streamed = await adapter.generateText({ ...input, onProgress: event => progress.push(event.type) });
    assert.deepEqual(progress, ["text", "step"]);
    assert.equal(streamed.text, "world");
    assert.deepEqual(streamed.steps, result.steps);
  } finally {
    globalThis.fetch = original;
  }
});

test("the provider reserves the last step for an answer with earlier tool evidence", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "https://api.openai.test/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    const evidence = body.messages.find(({ role }: { role: string }) => role === "tool");
    const startParallel = !evidence && body.messages.some(({ content }: { content: string }) => content === "Read two reports.");
    const final = body.tool_choice === "none";
    if (final) {
      assert.deepEqual(JSON.parse(evidence.content), { status: "ok", count: 7 });
      assert.match(body.messages[0].content, /Answer with the available evidence/);
    } else {
      assert.equal(body.tool_choice, "auto");
    }
    const toolCall = {
      id: evidence ? "fixture-repeat" : "fixture-call", type: "function",
      function: { name: "read_report", arguments: "{}" },
    };
    const toolCalls = startParallel ? [toolCall, {
      id: "empty-report", type: "function", function: { name: "read_empty_report", arguments: "{}" },
    }] : [toolCall];
    const message = final
      ? { role: "assistant", content: "Verified count: 7. Remaining rows were not read." }
      : { role: "assistant", tool_calls: toolCalls };
    const finish_reason = final ? "stop" : "tool_calls";
    const base = { id: "fixture-reply", created: 1, model: "gpt-test" };
    if (body.stream) {
      const delta = "tool_calls" in message ? { ...message, tool_calls: toolCalls.map((call, index) => ({ ...call, index })) } : message;
      const chunk = { ...base, choices: [{ index: 0, delta, finish_reason }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    }
    return Response.json({ ...base, choices: [{ index: 0, message, finish_reason }] });
  });
  const adapter = createVercelAIProviderFactory().create({
    key: "default", protocol: "openai", baseUrl: "https://api.openai.test/v1",
    apiKey: "fixture-key", enabled: true, modelId: "gpt-test",
  });
  const input = {
    system: "Verify the details.",
    prompt: "How many records?",
    maxSteps: 2,
    tools: [{
      key: "report.read", name: "read_report", description: "Read aggregate records.",
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({ status: "ok", count: 7 }),
    }],
  };
  const exhausted = await adapter.generateText(input);
  assert.equal(exhausted.finishReason, "tool-calls");
  assert.equal(exhausted.steps?.length, 2);
  const progress: string[] = [];
  for (const onProgress of [undefined, (event: { type: string }) => progress.push(event.type)]) {
    const result = await adapter.generateText({
      ...input,
      finalAnswerInstructions: "Answer with the available evidence.",
      onProgress,
    });
    assert.equal(result.finishReason, "stop");
    assert.equal(result.text, "Verified count: 7. Remaining rows were not read.");
    assert.equal(result.steps?.length, 2);
    assert.equal(result.steps?.[0]?.calls[0]?.key, "report.read");
  }
  const early = await adapter.generateText({
    ...input,
    maxSteps: 4,
    finalAnswerInstructions: "Answer with the available evidence.",
    answerAfterTool: ({ key, output }) => key === "report.read" && (output as { count?: number }).count === 7,
  });
  assert.equal(early.finishReason, "stop");
  assert.equal(early.steps?.length, 2);
  const partialBatch = await adapter.generateText({
    ...input,
    prompt: "Read two reports.",
    maxSteps: 4,
    tools: [...input.tools, {
      key: "report.empty", name: "read_empty_report", description: "Read a report without results.",
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({ status: "ok", count: 0 }),
    }],
    finalAnswerInstructions: "Answer with the available evidence.",
    answerAfterTool: ({ output }) => (output as { count?: number }).count === 7,
  });
  assert.deepEqual(partialBatch.steps?.map(step => step.calls.map(call => call.key)), [
    ["report.read", "report.empty"], ["report.read"], [],
  ]);
  assert.ok(progress.includes("tool-start"));
  assert.ok(progress.includes("text"));
});

test("recorded agent steps keep the tool key, input, and output", () => {
  const steps = readRunSteps([
    {
      stepNumber: 0,
      finishReason: "tool-calls",
      text: "",
      toolCalls: [
        { toolCallId: "call-1", toolName: "common_clock_now", input: {} },
        { toolCallId: "call-2", toolName: "common_clock_now", input: {}, invalid: true, error: new Error("Invalid fixture input") },
        { toolCallId: "call-3", toolName: "common_clock_now", input: {} },
      ],
      toolResults: [{ toolCallId: "call-1", toolName: "common_clock_now", output: { iso: "2026-01-02T03:04:05.000Z", unixMs: 1 } }],
      content: [{ type: "tool-error", toolCallId: "call-3", error: new Error("Fixture execution failed") }],
    },
    {
      stepNumber: 1,
      finishReason: "stop",
      text: "03:04",
      toolCalls: [],
      toolResults: [],
    },
  ], [{ key: "common.clock.now", name: "common_clock_now" }]);
  assert.equal(steps.length, 2);
  assert.equal(steps[0]?.step, 1);
  assert.equal(steps[0]?.calls[0]?.key, "common.clock.now");
  assert.equal(steps[0]?.calls[0]?.toolCallId, "call-1");
  assert.deepEqual(steps[0]?.calls[0]?.input, {});
  assert.deepEqual(steps[0]?.calls[0]?.output, { iso: "2026-01-02T03:04:05.000Z", unixMs: 1 });
  assert.deepEqual(steps[0]?.calls[1]?.output, { status: "failed", reason: "invalid_tool_input" });
  assert.deepEqual(steps[0]?.calls[2]?.output, { status: "failed" });
  assert.equal(steps[1]?.finishReason, "stop");
  assert.equal(steps[1]?.text, "03:04");
  assert.deepEqual(steps[1]?.calls, []);
});

test("createAI exposes run and unknown agents fail", async () => {
  const ai = await createAI({} as never, defineAIRegistry({
    providers: [defineAIProvider({ key: "default", protocol: "openai" })],
    agents: [
      defineAIAgent({
        key: "fixture.plain",
        instructions: "Hi",
        provider: "default",
        modelId: "gpt-code",
        output: "text",
      }),
    ],
  }));
  await assert.rejects(
    () => createAIService({
      app: {},
      registry: appAI,
      getConfig: async () => configOf({}),
      providers: provider([]),
    }).run({ agent: "missing.agent", prompt: "x" }),
    /not registered/,
  );
  assert.equal(typeof ai.run, "function");
});

test("translation writes the agent result and leaves the previous text when AI is not configured", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-ai-translation-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const jobs: { locale: string; attemptId: string; version: number; groupKey: string; key: string }[] = [];
  const queue = { async enqueue(input: { payload: { locale: string; attemptId: string; version: number; groupKey: string; key: string } }) { jobs.push(input.payload); } };
  const translation = createTranslationService({ cache, database, queue: queue as never });
  const prompts: string[] = [];
  const translating: Pick<AI, "run"> = {
    async run(input: AIRunInput): Promise<AIRunResult> {
      prompts.push(input.prompt ?? "");
      return {
        text: JSON.stringify({ title: "\u6e2f\u6e7e", count: 1 }),
        json: { title: "\u6e2f\u6e7e", count: 1 },
        model: "gpt-code",
        finishReason: "stop",
        steps: [],
        usage: {},
      };
    },
  };
  try {
    database.execute(renderSqlSchema(translationTables));
    await translation.setGroupLocales({ groupKey: "site.site-1", sourceLocale: "en", locales: ["zh-cn"] });
    await translation.submit("site.site-1", "test.translation.value-1", { title: "Harbor", count: 1 });
    const latestJob = () => {
      const job = [...jobs].reverse().find((item) => item.attemptId);
      if (!job) throw new Error("Translation job is missing");
      return job;
    };
    await runTranslateKey(
      { database, cache, translation, queue: queue as never, ai: translating },
      latestJob(),
    );
    assert.match(prompts[0] ?? "", /"targetLocale":"zh-cn"/);
    assert.equal((prompts[0] ?? "").includes("\"previous\""), false);
    const translated = await translation.get("test.translation.value-1", "zh-cn");
    assert.deepEqual(translated?.value, { title: "\u6e2f\u6e7e", count: 1 });
    assert.equal(translated?.origin, "translated");
    await translation.submit("site.site-1", "test.translation.value-1", { title: "Pier", count: 1 });
    const broken: Pick<AI, "run"> = {
      async run() {
        return {
          text: "{}",
          json: { title: 42, count: 1 },
          model: "gpt-code",
          finishReason: "stop",
          steps: [],
          usage: {},
        };
      },
    };
    await runTranslateKey(
      { database, cache, translation, queue: queue as never, ai: broken },
      latestJob(),
    );
    assert.deepEqual((await translation.get("test.translation.value-1", "zh-cn"))?.value, { title: "\u6e2f\u6e7e", count: 1 });
    const unconfigured: Pick<AI, "run"> = {
      async run() {
        throw new AINotConfiguredError();
      },
    };
    await database.prepare("update translation_work set state = 'queued', next_attempt_at = ? where key = ? and locale = 'zh-cn'")
      .bind(new Date(Date.now() + 60_000).toISOString(), "test.translation.value-1").run();
    await runTranslateKey(
      { database, cache, translation, queue: queue as never, ai: unconfigured },
      latestJob(),
    );
    const kept = await translation.get("test.translation.value-1", "zh-cn");
    assert.deepEqual(kept?.value, { title: "\u6e2f\u6e7e", count: 1 });
    assert.equal(kept?.origin, "translated");
    assert.equal(kept?.sourceVersion, 1);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a disabled provider leaves translation work available for recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-ai-translation-disabled-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const jobs: { locale: string; attemptId: string; version: number; groupKey: string; key: string }[] = [];
  const queue = { async enqueue(input: { payload: { locale: string; attemptId: string; version: number; groupKey: string; key: string } }) { jobs.push(input.payload); } };
  const translation = createTranslationService({ cache, database, queue: queue as never });
  try {
    database.execute(renderSqlSchema(translationTables));
    await translation.setGroupLocales({ groupKey: "site.site-1", sourceLocale: "en", locales: ["zh-cn"] });
    await translation.submit("site.site-1", "test.translation.value-1", { title: "Harbor" });
    const job = jobs.at(-1);
    if (!job) throw new Error("Translation job is missing");
    await runTranslateKey(
      {
        database,
        cache,
        translation,
        queue: queue as never,
        ai: { async run() { throw new AIProviderDisabledError("default"); } },
      },
      job,
    );
    assert.equal(await translation.get("test.translation.value-1", "zh-cn"), undefined);
    const waiting = await database.prepare("select state, attempt_count, last_error from translation_work where key = ? and locale = 'zh-cn'")
      .bind("test.translation.value-1")
      .first<{ state: string; attempt_count: number; last_error: string | null }>();
    assert.equal(waiting?.state, "queued");
    assert.equal(waiting?.attempt_count, 1);
    assert.match(waiting?.last_error ?? "", /disabled/);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("translation generate fails before the model when the saved provider is disabled", async () => {
  const calls: RecordedCall[] = [];
  const ai = createAIService({
    app: {},
    registry: defineAIRegistry({
      providers: [defineAIProvider({ key: "default", protocol: "openai", enabled: true })],
      agents: [
        defineAIAgent({
          key: translationAgent,
          instructions: "Translate.",
          provider: "default",
          modelId: "gpt-code",
          output: "json",
        }),
      ],
    }),
    getConfig: async () => configOf({
      "ai.provider.default": { value: { apiKey: "secret", enabled: false } },
    }),
    providers: provider(calls),
  });
  const started = Date.now();
  await assert.rejects(
    () => generateTranslation(ai, { sourceLocale: "en", targetLocale: "zh-cn", value: { title: "Harbor" } }),
    AIProviderDisabledError,
  );
  assert.equal(calls.length, 0);
  assert.ok(Date.now() - started < 1_000);
});

test("catalog hides secrets and writes only changed private fields", async () => {
  const calls: RecordedCall[] = [];
  const { registry: defined } = registry();
  const records: Record<string, { value: JsonValue; visibility?: "private" | "public" }> = {};
  const ai = createAIService({
    app: {},
    registry: defined,
    getConfig: async () => configOf(records),
    providers: provider(calls),
  });
  const initial = await ai.describe();
  assert.equal(initial.stats.agents, 3);
  assert.equal(initial.stats.tools, 1);
  assert.equal(initial.providers[0]?.apiKeySet, true);
  assert.equal(JSON.stringify(initial).includes("code-key"), false);
  const agent = initial.agents.find((item) => item.key === "fixture.read");
  assert.ok(agent);
  const saved = await ai.updateAgent({
    key: agent.key,
    instructions: "Read it again.",
    provider: agent.provider,
    modelId: agent.modelId,
    tools: [...agent.tools],
    maxSteps: agent.maxSteps,
    enabled: agent.enabled,
    temperature: null,
    maxOutputTokens: null,
  }, "admin");
  assert.equal(saved.agents.find((item) => item.key === "fixture.read")?.instructions, "Read it again.");
  assert.deepEqual(records["ai.agent.fixture.read"]?.value, { instructions: "Read it again." });
  await ai.updateAgent({
    key: agent.key,
    instructions: agent.defaults.instructions,
    provider: agent.defaults.provider,
    modelId: agent.defaults.modelId,
    tools: [...agent.defaults.tools],
    maxSteps: agent.defaults.maxSteps,
    enabled: true,
    temperature: null,
    maxOutputTokens: null,
  });
  assert.equal(records["ai.agent.fixture.read"], undefined);
  await ai.updateAgent({
    key: agent.key,
    instructions: ` ${agent.defaults.instructions} `,
    provider: ` ${agent.defaults.provider} `,
    modelId: ` ${agent.defaults.modelId} `,
    tools: agent.defaults.tools.map((tool) => ` ${tool} `),
    maxSteps: agent.defaults.maxSteps,
    enabled: true,
    temperature: null,
    maxOutputTokens: null,
  });
  assert.equal(records["ai.agent.fixture.read"], undefined);
  await ai.updateProvider({
    key: "default",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "next-key",
    enabled: true,
    clearApiKey: false,
  });
  assert.equal(JSON.stringify(await ai.describe()).includes("next-key"), false);
  await ai.updateProvider({
    key: "default",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/",
    apiKey: "next-key",
    enabled: true,
    clearApiKey: false,
  });
  assert.deepEqual(records["ai.provider.default"]?.value, { protocol: "anthropic", apiKey: "next-key" });
  assert.equal((await ai.describe()).providers.find((item) => item.key === "default")?.baseUrl, "https://api.anthropic.com/v1");
  await ai.updateProvider({
    key: "default",
    protocol: "openai",
    baseUrl: "",
    apiKey: "",
    enabled: true,
    clearApiKey: false,
  });
  assert.deepEqual(records["ai.provider.default"]?.value, { apiKey: "next-key" });
  await ai.updateProvider({
    key: "default",
    protocol: "openai",
    baseUrl: "",
    apiKey: "code-key",
    enabled: true,
    clearApiKey: false,
  });
  assert.equal(records["ai.provider.default"], undefined);
  assert.equal((await ai.describe()).providers.find((item) => item.key === "default")?.apiKeySet, true);
  await ai.updateTool({ key: "fixture.echo", description: "Custom echo" });
  await ai.run({ agent: "fixture.read", prompt: "fetch" });
  assert.deepEqual(calls.at(-1)?.descriptions, ["Custom echo"]);
  await ai.updateTool({ key: "fixture.echo", description: "Echo a URL" });
  assert.equal(records["ai.tool.fixture.echo"], undefined);
  await assert.rejects(() => ai.updateTool({ key: "missing.tool", description: "Nope" }), /not registered/);
});

test("provider prompt sends the input through the saved provider", async () => {
  const calls: RecordedCall[] = [];
  const { registry: defined } = registry();
  const records: Record<string, { value: JsonValue }> = {
    "ai.provider.default": { value: { apiKey: "saved-key" } },
    "ai.agent.fixture.read": { value: { modelId: "gpt-override" } },
  };
  const ai = createAIService({
    app: {},
    registry: defined,
    getConfig: async () => configOf(records),
    providers: provider(calls, "reply"),
  });
  assert.deepEqual(await ai.promptProvider({ modelId: "test-model", key: "default", input: "  hello  " }), { output: "reply" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.prompt, "hello");
  assert.equal(calls[0]?.system, "");
  assert.equal(calls[0]?.modelId, "test-model");
  assert.equal(calls[0]?.apiKey, "saved-key");
  assert.deepEqual(calls[0]?.tools, []);
  await assert.rejects(
    () => ai.promptProvider({ modelId: "test-model", key: "missing", input: "hello" }),
    (error: unknown) => error instanceof AIError && /not registered/.test(error.message),
  );
  await assert.rejects(
    () => ai.promptProvider({ modelId: "test-model", key: "default", input: "   " }),
    (error: unknown) => error instanceof AIError && /non-empty/.test(error.message),
  );
  assert.equal(calls.length, 1);
});

test("provider prompt requires a configured provider, independently of agents", async () => {
  const calls: RecordedCall[] = [];
  const bare = createAIService({
    app: {},
    registry: defineAIRegistry({
      providers: [defineAIProvider({ key: "default", protocol: "openai", enabled: true })],
      agents: [],
    }),
    getConfig: async () => configOf({}),
    providers: provider(calls),
  });
  await assert.rejects(
    () => bare.promptProvider({ modelId: "test-model", key: "default", input: "hello" }),
    AINotConfiguredError,
  );
  const unconfigured = createAIService({
    app: {},
    registry: defineAIRegistry({
      providers: [defineAIProvider({ key: "default", protocol: "openai", enabled: true })],
      agents: [
        defineAIAgent({
          key: "fixture.plain",
          instructions: "Hi",
          provider: "default",
          modelId: "gpt-code",
          output: "text",
        }),
      ],
    }),
    getConfig: async () => configOf({}),
    providers: provider(calls),
  });
  await assert.rejects(
    () => unconfigured.promptProvider({ modelId: "test-model", key: "default", input: "hello" }),
    AINotConfiguredError,
  );
  assert.equal(calls.length, 0);
});

test("test models are used without changing saved agent configuration", async () => {
  const calls: RecordedCall[] = [];
  const { registry: defined, marks } = registry();
  const ai = createAIService({ app: {}, registry: defined, getConfig: async () => configOf({}), providers: provider(calls) });
  await ai.run({ agent: "fixture.plain", prompt: "{}", modelId: "  custom/model  " });
  assert.equal(calls[0]?.modelId, "custom/model");
  assert.equal((await ai.describe()).agents.find((item) => item.key === "fixture.plain")?.modelId, "gpt-code");
  await ai.testToolWithModel({ key: "fixture.echo", provider: "default", modelId: "tool/model", input: '{"url":"https://example.com"}' });
  assert.equal(calls[1]?.modelId, "tool/model");
  assert.deepEqual(calls[1]?.tools, ["fixture_echo"]);
  assert.deepEqual(marks, ["https://example.com"]);
  await assert.rejects(() => ai.testToolWithModel({ key: "fixture.echo", provider: "default", modelId: " ", input: "{}" }));
});

test("listTools returns registered tools for option pickers", async () => {
  const { registry: defined } = registry();
  const ai = createAIService({
    app: {},
    registry: defined,
    getConfig: async () => configOf({}),
    providers: { create() { throw new Error("unused"); } },
  });
  const tools = await ai.listTools();
  assert.deepEqual(tools.map((tool) => tool.key), ["fixture.echo"]);
  assert.equal(typeof tools[0]?.description, "string");
  assert.ok((tools[0]?.description.length ?? 0) > 0);
});

test("stream forwards text and keeps tools inside the agent list", async () => {
  const seen: string[][] = [];
  const systems: string[] = [];
  const { registry: defined } = registry();
  const ai = createAIService({
    app: {},
    registry: defined,
    getConfig: async () => configOf({}),
    providers: {
      create() {
        return {
          async generateText() {
            throw new Error("unused");
          },
          async *streamText(input: { system: string; tools: readonly { key: string }[] }) {
            systems.push(input.system);
            seen.push(input.tools.map((tool) => tool.key));
            yield { type: "text" as const, text: "Hi" };
            yield { type: "done" as const, text: "Hi", finishReason: "stop" as const, usage: {}, model: "gpt-code" };
          },
        };
      },
    },
  });
  const events = [];
  for await (const event of ai.stream({ agent: "fixture.read", prompt: "hello", tools: [] })) events.push(event);
  assert.deepEqual(seen[0], []);
  assert.deepEqual(events.map((event) => event.type), ["text", "done"]);
  const limited = [];
  for await (const event of ai.stream({ agent: "fixture.read", prompt: "hello", tools: ["fixture.echo", "missing.tool"] })) {
    limited.push(event.type);
  }
  assert.deepEqual(seen[1], ["fixture.echo"]);
  assert.deepEqual(limited, ["text", "done"]);
  for await (const _event of ai.stream({
    agent: "fixture.read",
    prompt: "hello",
    instructions: "Prefer short answers.",
  })) {
    /* drain */
  }
  assert.equal(systems[2], "Read the page.\n\nPrefer short answers.");
});

test("agent usage accumulates calls and tokens", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-ai-usage-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "ai-usage.sqlite"), Sqlite);
  database.execute(renderSqlSchema(aiTables));
  const usage = createAIUsageStore(() => Promise.resolve(database));
  const { registry: defined } = registry();
  const records: Record<string, { value: JsonValue }> = {};
  const calls: RecordedCall[] = [];
  const ai = createAIService({
    app: {},
    registry: defined,
    getConfig: async () => configOf(records),
    providers: provider(calls),
    usage,
  });
  try {
    const initial = await ai.describe();
    assert.equal(initial.stats.calls, 0);
    assert.equal(initial.stats.totalTokens, 0);
    assert.deepEqual(initial.agents.find((agent) => agent.key === "fixture.read")?.usage, {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    });
    await ai.run({ agent: "fixture.read", prompt: "hello" });
    const created = await database.prepare("select created_at, calls from ai_agent_usage where agent_key = ?")
      .bind("fixture.read")
      .first<{ created_at: string; calls: number }>();
    await ai.run({ agent: "fixture.read", prompt: "hello again" });
    const saved = await database.prepare("select created_at, updated_at, calls, input_tokens, output_tokens, total_tokens from ai_agent_usage where agent_key = ?")
      .bind("fixture.read")
      .first<{
        created_at: string;
        updated_at: string;
        calls: number;
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
      }>();
    assert.equal(saved?.created_at, created?.created_at);
    assert.equal(saved?.calls, 2);
    assert.equal(saved?.input_tokens, 4);
    assert.equal(saved?.output_tokens, 6);
    assert.equal(saved?.total_tokens, 10);
    await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), /invalid JSON/);
    assert.deepEqual(await usage.list().then((rows) => rows.get("fixture.plain")), {
      calls: 1,
      inputTokens: 2,
      outputTokens: 3,
      totalTokens: 5,
    });
    records["ai.agent.fixture.plain"] = { value: { enabled: false } };
    const beforeDisabled = await usage.list();
    await assert.rejects(() => ai.run({ agent: "fixture.plain", prompt: "hi" }), AIAgentDisabledError);
    await assert.rejects(() => ai.run({
      agent: "fixture.read",
      prompt: "hi",
      messages: [{ role: "user", content: "hi" }],
    }), /exactly one prompt/);
    await assert.rejects(() => ai.run({ agent: "missing.agent", prompt: "x" }), /not registered/);
    assert.deepEqual(await usage.list(), beforeDisabled);
    const beforePrompt = await usage.list();
    assert.equal((await ai.promptProvider({ modelId: "test-model", key: "default", input: "ping" })).output, "ok");
    assert.deepEqual(await usage.list(), beforePrompt);
    const beforeTool = await usage.list();
    await ai.testTool({ key: "fixture.echo", input: JSON.stringify({ url: "https://example.com" }) });
    assert.deepEqual(await usage.list(), beforeTool);
    await usage.record("gone.agent", { inputTokens: 9, outputTokens: 9, totalTokens: 18 }, "2026-01-01T00:00:00.000Z");
    const catalog = await ai.describe();
    assert.equal(catalog.agents.some((agent) => agent.key === "gone.agent"), false);
    assert.equal(catalog.agents.find((agent) => agent.key === "fixture.other")?.usage.calls, 0);
    assert.equal(catalog.stats.calls, 3);
    assert.equal(catalog.stats.inputTokens, 6);
    assert.equal(catalog.stats.outputTokens, 9);
    assert.equal(catalog.stats.totalTokens, 15);
    await assert.rejects(
      () => database.prepare(
        "insert into ai_agent_usage (agent_key, calls, input_tokens, output_tokens, total_tokens, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)",
      ).bind("bad.agent", -1, 0, 0, 0, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z").run(),
      /CHECK|constraint/i,
    );
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("usage keeps tokens from failed steps, streams, and hook errors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-ai-usage-edge-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "ai-usage.sqlite"), Sqlite);
  database.execute(renderSqlSchema(aiTables));
  const usage = createAIUsageStore(() => Promise.resolve(database));
  const { registry: defined } = registry();
  const base = {
    app: {},
    getConfig: async () => configOf({}),
    usage,
  };
  try {
    const partial = createAIService({
      ...base,
      registry: defined,
      providers: {
        create() {
          return {
            async generateText() {
              return { text: "ok", model: "gpt-code", finishReason: "stop" as const, usage: { inputTokens: 4 } };
            },
          };
        },
      },
    });
    await partial.run({ agent: "fixture.other", prompt: "part" });
    assert.deepEqual(await usage.list().then((rows) => rows.get("fixture.other")), {
      calls: 1,
      inputTokens: 4,
      outputTokens: 0,
      totalTokens: 4,
    });
    const zeroTotal = createAIService({
      ...base,
      registry: defined,
      providers: {
        create() {
          return {
            async generateText() {
              return {
                text: "ok",
                model: "gpt-code",
                finishReason: "stop" as const,
                usage: { inputTokens: 1, outputTokens: 2, totalTokens: 0 },
              };
            },
          };
        },
      },
    });
    await zeroTotal.run({ agent: "fixture.other", prompt: "zero" });
    assert.equal((await usage.list()).get("fixture.other")?.totalTokens, 4);
    const stepped = createAIService({
      ...base,
      registry: defined,
      providers: {
        create() {
          return {
            async generateText() {
              return {
                text: "",
                model: "gpt-code",
                finishReason: "tool-calls" as const,
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                steps: [],
              };
            },
          };
        },
      },
    });
    await assert.rejects(() => stepped.run({ agent: "fixture.read", prompt: "step" }), AIMaxStepsError);
    assert.equal((await usage.list()).get("fixture.read")?.totalTokens, 2);
    const thrown = createAIService({
      ...base,
      registry: defined,
      providers: {
        create() {
          return {
            async generateText() {
              throw new Error("model down");
            },
          };
        },
      },
    });
    const beforeThrow = await usage.list();
    await assert.rejects(() => thrown.run({ agent: "fixture.read", prompt: "down" }), /model down/);
    assert.deepEqual(await usage.list(), beforeThrow);
    const streamed = createAIService({
      ...base,
      registry: defined,
      providers: {
        create() {
          return {
            async generateText() {
              throw new Error("unused");
            },
            async *streamText() {
              yield { type: "text" as const, text: "Hi" };
              yield { type: "done" as const, text: "Hi", finishReason: "stop" as const, usage: { outputTokens: 6 }, model: "gpt-code" };
            },
          };
        },
      },
    });
    const events = [];
    for await (const event of streamed.stream({ agent: "fixture.read", prompt: "stream" })) events.push(event.type);
    assert.deepEqual(events, ["text", "done"]);
    assert.deepEqual((await usage.list()).get("fixture.read"), {
      calls: 2,
      inputTokens: 1,
      outputTokens: 7,
      totalTokens: 8,
    });
    const open = createAIService({
      ...base,
      registry: defined,
      providers: {
        create() {
          return {
            async generateText() {
              throw new Error("unused");
            },
            async *streamText() {
              yield { type: "text" as const, text: "Hi" };
            },
          };
        },
      },
    });
    const unfinished = [];
    for await (const event of open.stream({ agent: "fixture.other", prompt: "open" })) unfinished.push(event.type);
    assert.deepEqual(unfinished, ["text", "done"]);
    assert.equal((await usage.list()).get("fixture.other")?.calls, 2);
    const hookedStream = createAIService({
      ...base,
      registry: defineAIRegistry({
        providers: [...defined.providers.values()],
        agents: [...defined.agents.values()],
        toolModules: defined.toolModules,
        hooks: [
          defineAIRunHook({
            key: "fixture.stream-fail",
            agents: ["fixture.other"],
            create() {
              return async () => {
                throw new Error("stream hook failed");
              };
            },
          }),
        ],
      }),
      providers: {
        create() {
          return {
            async generateText() {
              throw new Error("unused");
            },
            async *streamText() {
              yield {
                type: "done" as const,
                text: "x",
                finishReason: "stop" as const,
                usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 },
                model: "gpt-code",
              };
            },
          };
        },
      },
    });
    const hookedEvents: string[] = [];
    await assert.rejects(async () => {
      for await (const event of hookedStream.stream({ agent: "fixture.other", prompt: "hook" })) {
        hookedEvents.push(event.type);
      }
    }, /stream hook failed/);
    assert.deepEqual(hookedEvents, []);
    assert.equal((await usage.list()).get("fixture.other")?.calls, 3);
    const hooked = createAIService({
      ...base,
      registry: defineAIRegistry({
        providers: [...defined.providers.values()],
        agents: [...defined.agents.values()],
        toolModules: defined.toolModules,
        hooks: [
          defineAIRunHook({
            key: "fixture.fail",
            agents: ["fixture.read"],
            create() {
              return async () => {
                throw new Error("hook failed");
              };
            },
          }),
        ],
      }),
      providers: provider([]),
    });
    await assert.rejects(() => hooked.run({ agent: "fixture.read", prompt: "hook" }), /hook failed/);
    assert.equal((await usage.list()).get("fixture.read")?.calls, 3);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a usage write failure fails the run and withholds stream done", async () => {
  const { registry: defined } = registry();
  const ai = createAIService({
    app: {},
    registry: defined,
    getConfig: async () => configOf({}),
    usage: {
      async record() {
        throw new Error("usage failed");
      },
      async list() {
        return new Map();
      },
    },
    providers: {
      create() {
        return {
          async generateText() {
            return { text: "ok", model: "gpt-code", finishReason: "stop" as const, usage: { totalTokens: 1 } };
          },
          async *streamText() {
            yield { type: "text" as const, text: "Hi" };
            yield { type: "done" as const, text: "Hi", finishReason: "stop" as const, usage: { totalTokens: 1 }, model: "gpt-code" };
          },
        };
      },
    },
  });
  await assert.rejects(() => ai.run({ agent: "fixture.read", prompt: "hi" }), /usage failed/);
  const events: string[] = [];
  await assert.rejects(async () => {
    for await (const event of ai.stream({ agent: "fixture.read", prompt: "hi" })) events.push(event.type);
  }, /usage failed/);
  assert.deepEqual(events, ["text"]);
  assert.equal((await ai.run({ agent: "fixture.read", prompt: "trial", recordUsage: false })).text, "ok");
  const trialEvents: string[] = [];
  for await (const event of ai.stream({ agent: "fixture.read", prompt: "trial", recordUsage: false })) trialEvents.push(event.type);
  assert.deepEqual(trialEvents, ["text", "done"]);
});
