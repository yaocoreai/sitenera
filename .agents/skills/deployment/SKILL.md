---
name: deployment
description: Use for operating, configuring, diagnosing, or deploying sitenera standalone, container, and Cloudflare environments. Use the corresponding skills for code development and site content operations.
---

# Operations and deployment

First follow the [shared working rules](../shared.md).

Read `AGENTS.md` and `docs/deployment.md` first; read `docs/environment.md`, `docs/commands.md`, and relevant capability documentation as needed, and check `package.json`, `apps/admin/package.json`, and the actual configuration. Establish the target environment, current state, impact, dependencies, and recovery procedure for failure. Confirm production operations, paid resources, and destructive operations in advance. A command's own interactive confirmation or `--yes` does not replace user authorization.

Build and deploy the public site and admin separately; the admin is not included in the public site build. Cloudflare browser uploads use presigned R2 S3 API URLs; configure bucket CORS and the public-site Worker signing credentials. No separate upload Worker is deployed. The target configuration determines runtime bindings and the actual database, cache, and object storage. Before database migrations, cache operations, data synchronization, or cleanup, use the command documentation to confirm endpoints and write effects; do not assume an operation is local based on its name. Afterward verify the service entry points and relevant dependencies for the target; report the actual state and recovery if it fails.

Also use the development skill when modifying code, build, or environment configuration; use the operation skill when modifying site content or handling forms. Do not proactively change `.version` or make a release commit; do not invent scripts or APIs that do not exist.
