# Service AI

## Description

`app.ai()` runs model calls or streams by registered Agent key. Business code supplies input and optional instructions; code registration and permitted configuration overrides determine provider, model, tools, and output type.

## How It Works

`packages/service/app/ai.ts` registers the default provider, Agents, and tools. Current Agents include translation `translation.translate`, SEO text `cms.seo.generate`, and support `chat.support`. Translation and SEO return JSON; support returns text and can call registered tools. The AI capability does not store conversations; the chat feature manages chat history.

Private `ai.agent.{agentKey}` configuration can override a registered Agent's instructions, provider, model, tools, and execution parameters. `ai.provider.{providerKey}` can override provider protocol, address, secret, and enabled state. Configuration cannot create Agents or providers absent from code. Supported protocols are `openai`, `anthropic`, and `openai-compatible`; calls fail when unconfigured or disabled.

`run` accepts `prompt` or `messages`; JSON output must parse as JSON. Tool input is validated, and ordinary execution failures are returned to the model as tool results; request cancellation continues to throw. `maxSteps` limits model execution steps rather than individual tool calls. A non-streaming `run` ending in `tool-calls` throws `AIMaxStepsError`; streaming calls return the finish reason in their completion event. Model usage is recorded per Agent. General network tools restrict protocols, destinations, and redirects; CMS tools read but do not write content.


## Example

```ts
const ai = await app.ai();
const result = await ai.run({
  agent: "translation.translate",
  prompt: JSON.stringify({ sourceLocale: "en", targetLocale: "zh-cn", value: { title: "Harbor" } }),
});
```

Translation results use `result.json`; the translation service checks structure and saves them. See [Translation](service-translation.md). Admin routes under `/_/admin/ai/` configure, probe, and test; they report whether a secret exists without returning it. Provider and Agent tests use the entered model ID without changing saved Agent configuration. Tool tests use the selected provider and model to request a tool call and show its steps.

### Public chat and CMS tools

A request's site and current page govern chat context. Use `chat.context.get` for the current page, `chat.knowledge.query` for configured cards and forms, and `cms.entry.search.public` for published CMS content. Search selects scope by `moduleKey` or `moduleId` when known, with source-language terms matching the site's default locale. Matching text comes from `cms_index_search`. For one topic, `primaryTopicOnly` prioritizes the first search term and matching structured lists over alternate terms. Results can expose `source.title` and `source.href`. Chat citations identify a verified entry from the current turn and resolve to clickable source URLs.

## Entry Points

- `packages/service/app/ai.ts`: provider, Agent, and tool registration.
- `packages/service/common/ai`: model calls, tools, usage, and Admin APIs.
- `packages/service/features/cms/ai`: CMS read tools.
- `packages/service/features/chat`: support context and sessions.
