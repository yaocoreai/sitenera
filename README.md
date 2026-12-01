# Sitenera

Sitenera is an open-source CMS for company websites and news or editorial sites. Service handles business operations and storage, Admin is the editing workspace, and CMS + Theme turns structured content into public pages.

## Features

- Build company pages with editable sections and publish articles with shared templates.
- Manage localized content, public URLs, SEO, media, and inquiry forms.
- Use AI for translation, SEO drafts, and Admin assistance.
- Deploy on standalone Node, in containers, or on Cloudflare Workers. Workers serves generated HTML for URLs in static publication and uses SSR for previews and fallback.

## Try the demo

With Node.js 22.22.0 or later, run `npm ci` and `npm run dev:demo`, then open [localhost:4321](http://localhost:4321). The demo uses the lightweight `packages/theme-lite` theme and local mock content. The theme workbench is at [/_demo](http://localhost:4321/_demo).

Run `npm run build:demo` to export the demo to `deploy/demo/`.

## Local development

Install dependencies, create the local environment file for a fresh checkout, and start the development environment. If `.env.standalone` already exists, use it and run `npm run dev`.

```bash
npm ci
node --input-type=module -e '
  import { randomBytes } from "node:crypto";
  import { readFileSync, writeFileSync } from "node:fs";
  const template = readFileSync(".env.standalone.example", "utf8").trimEnd();
  const keys = ["APP_KEY", "THEME_KEY"].map(name => name + "=" + randomBytes(32).toString("hex"));
  writeFileSync(".env.standalone", [template, ...keys, ""].join("\n"), { flag: "wx", mode: 0o600 });
'
npm run dev
```

The development suite applies migrations to its local SQLite database and starts the public site on port 3000 and Admin on port 3001. On a fresh database, open the [Admin installer](http://localhost:3001/install) to create the first administrator and initialize the site with `theme-lite`. See the [installation guide](docs/admin-install.md) and [deployment guide](docs/deployment.md) for the setup flow and other runtimes.

## Documentation

The [product website source](packages/theme-sitenera/README.md) includes user guides in English and Simplified Chinese. The [repository reference](docs/README.md) records implementation details for developers and agents.

- [Architecture](docs/architecture.md)
- [Admin UI](docs/admin-ui.md)
- [Admin API](docs/admin-api.md)
- [Admin Agent](docs/admin-agent.md)
- [Admin localization](docs/admin-i18n.md)
- [Admin tables](docs/admin-table.md)
- [Admin installation](docs/admin-install.md)
- [Deployment](docs/deployment.md)
- [Environment variables](docs/environment.md)
- [Commands](docs/commands.md)
- [Content management](docs/cms.md)
- [Service](docs/service.md)
- [Payments](docs/service-payment.md)

## License

Sitenera source code is licensed under [MIT](LICENSE) © 2026 Chen Builds Studio.

- The bundled Geist fonts use the [SIL Open Font License 1.1](apps/admin/src/assets/fonts/OFL.txt).
- This product includes GeoLite Data created by MaxMind, available from [MaxMind](https://www.maxmind.com). See the [GeoLite database notes](docs/service-geo.md#bundled-geolite-databases).

# sitenera
