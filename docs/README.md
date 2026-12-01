# Sitenera

Sitenera is an open-source CMS for company websites and news or editorial sites. Service handles business operations and storage, Admin is the editing workspace, and CMS + Theme turns structured content into public pages.

## Features

- Build company pages with editable sections and publish articles with shared templates.
- Manage localized content, public URLs, SEO, media, and inquiry forms.
- Use AI for translation, SEO drafts, and Admin assistance.
- Deploy on standalone Node, in containers, or on Cloudflare Workers. Workers serves generated HTML for URLs in static publication and uses SSR for previews and fallback.

## Local development

Node.js 22.22.0 or later is required. Install dependencies and start the development environment:

```bash
npm install
npm run dev
```

The development environment reads `.env.standalone`. By default, the public site runs at [localhost:3000](http://localhost:3000) and the admin application at [localhost:3001](http://localhost:3001). See the [deployment guide](deployment.md) and [environment variables](environment.md) for configuration and other run modes.

## Documentation

- [Architecture](architecture.md)
- [Admin UI](admin-ui.md)
- [Admin API](admin-api.md)
- [Admin Agent](admin-agent.md)
- [Admin localization](admin-i18n.md)
- [Admin tables](admin-table.md)
- [Admin installation](admin-install.md)
- [Deployment](deployment.md)
- [Environment variables](environment.md)
- [Commands](commands.md)
- [Content management](cms.md)
- [Service](service.md)
- [Payments](service-payment.md)

## License

[MIT](../LICENSE) © 2026 Chen Builds Studio

## Benchmarks

- [WordPress benchmark report](wordpress-benchmark-report.md)
- [WordPress benchmark setup](wordpress-benchmark-setup.md)
