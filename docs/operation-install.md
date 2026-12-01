# Install the Sitenera operation skill

1. Extract the package and copy the entire `operation` directory into `~/.agents/skills/`. The resulting entry point is `~/.agents/skills/operation/SKILL.md`. [Codex skill locations](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)
2. Start a new Codex chat and invoke `$operation`. Use a signed-in Admin browser for routine UI tasks. Configure the CLI and Agent token for API calls, deployed guides, or browser tool tickets.

## Configure the CLI

Use Node.js 22.22 or later. In the installed `operation` directory, create `.env` from its template. This command preserves existing files and uses mode `0600` where supported.

```sh
node -e "const fs = require('node:fs'); fs.writeFileSync('.env', fs.readFileSync('.env.example'), { flag: 'wx', mode: 0o600 })"
```

Set `AGENT_TOKEN` in `.env` using a key created by the administrator after confirming their current password. The template supplies deployed Admin documentation and Service addresses. On macOS or Linux, use `chmod 600 .env` to restrict an existing file.

Check the setup by asking `$operation` to read the deployed guides and list the site-file operations. Restart Codex if the skill list remains unchanged. The package includes the Admin OpenAPI catalog, so the workstation can use it without a repository checkout or project dependencies. For local development, use `.env.local.example` and `.env.local`.

Configured `admin_page_inspect` and `admin_page_call` tools exchange tickets through the MCP bridge. For direct `window.CMSAgent` calls, sign in as the administrator who issued the key and use `scripts/api.mjs ticket`. The browser receives only a temporary ticket. See the skill's `references/browser-transports.md`.

Upgrade by merging the packaged files into the skill directory and retaining configured `.env` and `.env.local` files.
