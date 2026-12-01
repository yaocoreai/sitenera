# Path redirects

Use `/cms/redirects` to manage public-site redirects. Check existing rules by `fromPath` with `GET /_/admin/cms-redirect/list`. Omitting `host` shows site-wide and domain rules. Passing it explicitly filters to that domain. A matching host-specific rule takes precedence over the site-wide rule with `host: null`.

Create a rule with `fromPath`, `toPath`, and optional `host`. Both paths are site-relative. The target can include a fragment. Path fields exclude query strings. The default status is 302. Use 301 for a permanent redirect. For updates and deletions, send the record ID as `redirectId` and the latest `expectedRevision`. To make a rule site-wide, update it with `host: null`.

Reread the rule after writing and request the affected public URL with redirect following disabled. Check the status and `Location` header, existing chains, and entry URLs with query parameters. See [Domains](/llms/cms-domains.txt) for host-level redirects.
