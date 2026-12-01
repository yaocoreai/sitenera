# Admin page Agent transports

Use these options when the task benefits from structured actions on the active Admin page, or when the user requests the page Agent. Ordinary browser UI operation and direct Service APIs are also available when appropriate; neither is a page Agent call.

- An available `admin_page_inspect` / `admin_page_call` MCP can inspect the target tab and execute discovered actions with their scope and input schema. The bridge handles challenges and tickets.
- A browser tool capable of executing the required page JavaScript can invoke `window.CMSAgent` using the challenge and ticket flow in SKILL.md. This is capability-based and is not limited to a particular browser tool. Read-only DOM evaluators cannot execute that flow.
- In a repository checkout, the stdio bridge described in SKILL.md is another option if the client can register it and a dedicated local debugging browser is available. It requires a signed-in tab and an Agent key for the same account; it does not attach to an arbitrary existing browser session. The standalone skill package does not include this bridge.

Honor a user-specified method. If it is unavailable, explain the limitation and do not misrepresent a substitute as that method. For an ordinary task, choose an available method suited to the task, without requiring the page Agent or an Agent key for normal browser UI actions. Respect tool restrictions; do not bypass them through another transport.

Keep Agent keys in the selected environment, pass only short-lived tickets to the page, and never include credentials in output. After a dispatched write with an uncertain result, inspect state before retrying.
