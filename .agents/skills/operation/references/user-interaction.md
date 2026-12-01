# Admin user interaction protocol

Use the steps below for external clients. The built-in Admin chat waits for the dialog to finish and receives the final receipt in the same turn.

1. Discover `requestUserInteraction` with `admin_assistant_context` and `{ op: "read" }`. In the stdio bridge, use `admin_page_inspect`.
2. Use the returned `scope` to execute `requestUserInteraction` with the arguments below. Use `{ op: "execute", scope, action, args }` with `admin_assistant_context`, or pass `{ scope, action, args }` to `admin_page_call` in the stdio bridge.
3. The action opens an Admin `PageDialog` and immediately returns `awaiting_confirmation` with `output.interactionId`. The user responds in Admin. New Agent mutations pause while the dialog is open.
4. Rediscover the page to get its current scope, then execute `readUserInteraction` with `{ interactionId }`. With the direct browser bridge, use a fresh challenge and ticket for each tool call. With the stdio bridge, read the result from `structuredContent`.

If page discovery returns `readActionCatalog`, execute it in the current scope with `{ prefix: "requestUserInteraction" }` or `{ prefix: "readUserInteraction" }` to discover the action before calling it.

| Action arguments | User interaction and receipt |
| --- | --- |
| `{ kind: "confirm", message: "Review the draft?" }` | The user can confirm, producing `output.status: "confirmed"`. |
| `{ kind: "text", message: "Enter the draft title." }` | The user explicitly submits up to 2,000 characters to the Agent. The receipt contains `output.status: "submitted"` and `output.content`. |
| `{ kind: "verify_password" }` | The signed-in administrator enters their current password in the fixed browser password prompt. The receipt contains `output.status: "verified"` and `output.verified: true`. |

An open request returns `awaiting_confirmation`. Closing or cancelling the dialog produces a `cancelled` receipt. After 120 seconds a pending request produces an `expired` receipt. Starting a new chat, changing pages, or switching login sessions ends pending interactions and clears their receipts. Reading a cleared receipt returns `unavailable` with `output.reason: "user_interaction_unavailable"`.

Have the user enter the password directly in the password dialog. Keep passwords out of chat, tool arguments, text prompts, environment files, and CLI requests. Confirmation and password receipts record the browser interaction. Follow the authorization and verification steps for any subsequent business write.
