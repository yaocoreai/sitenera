# Markdown diagrams for development

Use short Mermaid diagrams in development discussions and reviews. Help the user see whether the architecture is respected and whether the proposed behavior matches the intended mechanism. Choose one diagram for each distinct question and show only the affected path.

| Focus | Show |
| --- | --- |
| Architecture | Affected modules, their responsibilities, public boundaries, dependency direction, and the owner of the data or rule |
| Behavior | Entry point, handler, use case, key transformation or model, and result. Show important branches when they change behavior |
| Data | Source, ownership, transformations, storage or transfer, and destination |
| Performance | Actual hot path, SQL, cache hits and misses, service or function calls, and relevant external I/O. Label measured durations with their source and conditions |

Use the [development workflow](workflow.md#scope-and-design) to decide when to show a proposal before implementation. At delivery, show the implemented route when it helps explain the change. Label a proposal as a proposal and distinguish measured observations from unmeasured steps. Use real entry points and responsibility names. Keep implementation details and arguments only when they affect the review. Use `...` in omitted payload fields, such as `{ header: { token, ... }, ... }`. Use placeholder values for credentials and sensitive data.

A small fix can use a short path or a sentence when that gives the same clarity. Add code links only for entry points useful to the discussion. Put durable diagrams in feature documentation when they explain a lasting flow.
