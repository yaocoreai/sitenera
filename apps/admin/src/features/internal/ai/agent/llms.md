# AI providers, agents, and tools

Use `/internal/ai` to configure model providers, built-in agents, and tools. Start with `GET /_/admin/ai/overview` for provider, agent, and tool keys and each agent's configured `modelId`. Use a model the selected provider supports. Provider or model changes affect agents using the configuration. The Admin Agent token authenticates API access.

`admin.assistant` is the built-in Admin assistant. Configure its model or run text tests from the agent list. In the chat panel it can use `admin_assistant_context` to read page state, discover registered actions, or invoke them. It can read feature guides with `admin_assistant_guide`. Agent tests have no browser state or guide authorization.

Open the assistant from the top right of a signed-in AdminShell page. The panel calls `POST /_/admin/ai/assistant-chat` with a conversation ending in the user message and optional page ID, feature, guide slug, view, site, module ID, and locale. Entry pages can also send selection count, up to 20 selected entry IDs, and the currently edited entry ID. JSON returns `data.output`. Request `Accept: application/x-ndjson` for text deltas, tool progress, and a terminal `done` or `error` event. The endpoint uses the configured assistant model.

Each turn loads the guide index and the guide for the page where it began. The streamed `reference` event reports `index` and optional `currentGuide` reads. For cross-feature questions, locate the guide in the index and call the guide tool. Chat always exposes context and guide tools. Live calls reserve at least three steps for reading, acting, and replying. A guide slug reads that guide directly. Without one, the live client checks the current page. After navigation it returns the new page ID with `page_changed`, so the assistant can choose a guide. Snapshot clients use the original page ID. The Admin origin must be allowed by Service. Results report unavailability or truncation.

With `liveBrowserTools: true`, streaming clients can receive `{type: "client-tool", name: "page" | "selection", callId}`. Read current browser state and send `callId`, `kind`, `status`, and optional `page` and `selection` to `POST /_/admin/admin-assistant/tool-result` within five seconds. Success returns `data.accepted: true`. After navigation report `page_changed` with the new page identity and omit its selection. Results belong to the original session and call ID. Duplicate or expired calls return 404. JSON and clients without live tools use the supplied snapshot.

Use page tool `op: "read"` to get `context`, action descriptions, parameter JSON Schema, and the current `scope`. To invoke an action supply `op: "execute"`, `scope`, `action`, and `args`. The live context event is `{type: "client-tool", name: "context", callId, request, expiresAt}`. The page validates scope and parameters and returns the result. Reads can include `actions` and execution can include `output`. Retrying historical responses exposes read-only access.

Use `admin_assistant_api_describe` to discover registered read-only management operations, then call `admin_assistant_api_call` with schema-valid arguments. Service applies the original route's authentication, permission checks, and parameter validation to the current Admin session.

External browser tools use `window.CMSAgent` v2. In the signed-in tab call `createChallenge({ op: "list" })` or `createChallenge({ op: "call", name, args })`. Use the operation skill's `api.mjs ticket` command and the same administrator's Agent key to obtain `data.ticket`. Call `listTools(ticket)` or `callTool({ name, args, ticket })` in the original tab. Match the tool name, argument values, and argument field order. Tickets last at most 30 seconds, can be used once, and are validated against the issuing key before execution.

## Run tests

| Operation | JSON body | Result |
| --- | --- | --- |
| `POST /_/admin/ai/provider-test` | `{key, protocol, baseUrl, apiKey}` | Connection probe returns `data.ok` and upstream HTTP `data.status`. |
| `POST /_/admin/ai/provider-prompt` | `{key, modelId, input}`, with provider key | Runs the prompt with the selected provider and model. JSON returns `data.output`. |
| `POST /_/admin/ai/agent-test` | `{key, modelId, input}`, with agent key | Runs the agent. JSON returns `data.output` and `data.steps`. |
| `POST /_/admin/ai/tool-test` | `{key, provider, modelId, input}`, with tool and provider keys | Tests the tool with the selected model. JSON returns `data.output` and `data.steps`. |

Prompt, agent, and tool tests return JSON by default. With `Accept: application/x-ndjson`, parse each line as an independent JSON object. A stream can include `{type: "text", text}`, `{type: "tool-start", name}`, and `{type: "step", step}`. The terminal `{type: "done", output}` confirms success. `{type: "error", message}` reports failure, including errors after an HTTP 200 stream is established.

Tests can call external models or selected tools. Use the corresponding update operation to save configuration, then reread the overview for the target key and run the applicable test.
