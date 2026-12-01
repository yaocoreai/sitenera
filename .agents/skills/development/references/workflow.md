# Development workflow

## Scope and design

1. Read the relevant feature documentation and trace the normal entry points, data ownership, and current tests. Verify the actual behavior in code or at runtime.
2. Define success and identify the supported workflows that could change. Handle small, reversible edits directly. For changes to public contracts, data ownership, architecture, or performance, draw the affected flow and show the proposal before editing. Follow the shared working rules for decisions that require agreement.
3. Group confirmed issues under one design. Fix the cause in its owning module, reuse existing behavior, and keep interfaces and state explicit. Add compatibility or migrations for evidenced requirements and supported data or callers that need them.
4. Keep English for code, configuration, tests, identifiers, sample data, and runtime fallback text. Saved copy and translations retain precedence.

## Module ownership and reuse

Keep business rules and persistence within their owning bounded context. Share through the established public contract. Prefer cohesive modules, a clear dependency direction, and the smallest implementation that meets the acceptance criteria.

- When at least two independent modules use the same stable behavior, consider extracting it to a shared layer with clear ownership.
- With three or more independent consumers, consider whether it is an architectural responsibility. Consumer count prompts review, while responsibility and dependency direction determine the layer.
- An essential platform contract, driver, or runtime capability may start in its architectural layer when its ownership is already clear.

## Verification and stopping

- Cover real inputs, authorization and data boundaries, and relevant failure or retry behavior. Follow the actual hot path for performance changes, including SQL, cache, services, and external I/O. Measure the affected path where possible and report observed results. Mark estimates or unchecked assumptions explicitly.
- Run the applicable existing tests, lint, type checks, and builds for code or build changes. Verify the relevant runtime, database, or bundle when it affects the outcome. For Admin pages, routes, or client state, verify the affected flow in a browser. For documentation-only work, check facts and affected links.
- A follow-up needs an affected supported workflow, evidence from an actual caller, test, or runtime, and a material impact on the goal. Synthetic reproductions must connect to supported inputs or callers. After a fix, rerun its regression and affected checks.
- Stop when acceptance criteria are met and the relevant checks pass. Report any blocked or unrun checks and their effect on acceptance. Consult the development boundaries before opening a repeat review.

## Local commands

Use `package.json` and `docs/deployment.md` for commands and target builds. When a task needs Astro, run `astro dev --root "$PWD/apps/sitenera" --background` from the repository root. Use the same absolute root with `astro dev status`, `astro dev logs`, and `astro dev stop`.
