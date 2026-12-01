---
name: development
description: Use for modifying or reviewing sitenera code, build configuration, and project documentation across Theme, Platform, Service, and Admin. Use operation for site content and deployment for environment operations.
---

# Development

Follow `AGENTS.md`, the [shared working rules](../shared.md), and the [development boundaries](boundaries.md). Verify current behavior against code, actual entry points, and tests.

- Establish acceptance criteria and trace the affected path before editing. Keep code small, safe, and within the owning DDD context. Use public contracts across contexts and preserve dependency direction.
- Express intent through names, types, structure, and tests. In maintained code, keep comments only for required licenses, generated markers, or tool directives. Remove obsolete explanatory comments from the code being changed.
- Use Markdown Mermaid diagrams to discuss architecture, behavior, data flow, or performance at the level the user needs for review.
- Close once relevant verification passes and all evidenced in-scope issues are resolved. Record lasting user guidance in the boundaries file. Keep `.version` unchanged during routine development.

## Reference index

Load only the references relevant to the task. Follow the documentation route in `AGENTS.md`.

- [Implementation, reuse, and verification](references/workflow.md) for development and review.
- [Markdown diagrams](references/diagrams.md) for design and implementation discussions.
- [Documentation](references/documentation.md) for authoring or moving project docs.
- [Service](references/service.md), [Admin](references/admin.md), [Platform](references/platform.md), or [Theme](references/theme.md) for each affected module.
