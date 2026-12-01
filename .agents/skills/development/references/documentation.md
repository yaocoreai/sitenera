# Documentation rules

Follow the language and synchronization rules in `AGENTS.md`. Write concise feature documentation that lets a new developer or agent understand the mechanism and find the code quickly.

## Content

- **Description and use** — Summarize the implemented feature and how to use its real entry points. Add runnable examples when they help.
- **Principles** — Describe data flow, responsibilities, behavior that callers depend on, and deliberate trade-offs. Use a small Mermaid diagram when it makes the mechanism easier to follow.
- **Evolution** — Record changes that require callers or operators to adapt, or that leave a material transition across module boundaries. State what changed, who is affected, and the migration or compatibility path. Omit this section for local changes or transitions already apparent in code, tests, or migrations when callers need no extra guidance.
- **Code entry points** — End with the few files, routes, or functions needed to trace the feature. Give each entry a short responsibility.

Skip sections without useful content. Use code, runtime behavior, and tests to check facts. Keep explanations of stable behavior and decisions. Leave branch-by-branch implementation, audit logs, and routine history in code, tests, or Git. Read documented trade-offs before treating a limitation as a defect.

## Organization

- Keep English repository documentation directly under `docs/`. Use one file per module or feature.
- Keep shared ownership, dependency direction, and request routing in `architecture.md`. Use `architecture-theme.md`, `architecture-service.md`, and `architecture-admin.md` for their respective mechanisms.
- Keep Admin design in `apps/admin/DESIGN.md`. Keep the root `README.md` as an English introduction and documentation index. Mark planned capabilities clearly when included.
- When moving or splitting a document, repair affected links and index entries. Follow the bilingual website documentation rules in `AGENTS.md` for public guides.
