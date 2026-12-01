# Repository instructions

## Task routing

- Use [development](.agents/skills/development/SKILL.md) for code, build configuration, and project documentation.
- Use [operation](.agents/skills/operation/SKILL.md) for site content, structure, and forms.
- Use [deployment](.agents/skills/deployment/SKILL.md) for environments, operations, and deployment.

Combine skills for cross-area tasks. Follow each selected skill's reference links for the affected scope.

Before deploying to Cloudflare production, verify the Worker bound to the requested hostname.

## Browser use

- Use `@Browser` for web previews, interactive verification, and screenshots. Do not launch the system-installed Google Chrome from the command line, including in headless mode.

## Language and documentation

- Reply in the user's current conversation language.
- Maintain repository documentation for agents in English under `docs/`. Start with `docs/architecture.md` when architecture or routing is relevant, and verify behavior against code.
- Maintain public website documentation in both Simplified Chinese and English under `packages/theme-sitenera/docs/`. Keep user-facing instructions self-contained on the website.
