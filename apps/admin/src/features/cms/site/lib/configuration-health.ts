import type { seoAuditApi, ConfigurationKey } from "@admin/api/modules/seo-audit";
import { msg } from "@admin/common/i18n";

const settings: Record<ConfigurationKey, [string, string, string]> = {
  site: [msg("Site availability"), msg("Activate the site."), "/cms/sites?view=settings"],
  domains: [msg("Public domain"), msg("Configure an independent public domain."), "/cms/domains"],
  templates: [msg("Page templates in published theme"), msg("Restore the templates used by active pages."), "/cms/themes"],
  injections: ["Document injections", msg("Check active injection content and domain bindings."), "/cms/injections"],
  redirects: [msg("Redirect chains"), msg("Resolve loops and chains longer than five redirects."), "/cms/redirects"],
  indexnow: [msg("IndexNow key files"), msg("Check the linked key file for each domain."), "/cms/domains"],
  languages: [msg("Language routing"), msg("Check the default language and language domains."), "/cms/sites?view=settings"],
  theme: [msg("Published theme"), msg("Publish an available theme."), "/cms/themes"],
  home: [msg("Public homepage"), msg("Publish a page at the root path."), "/cms/modules"],
  seo: [msg("Site SEO template"), msg("Configure the site SEO template."), "/cms/seo?view=settings"],
  manifest: [msg("Web app manifest"), msg("Set a name or short name in the manifest."), "/cms/sites?view=manifest"],
  consent: [msg("Consent policy references"), msg("Select existing policy entries."), "/cms/sites?view=consent"],
  comments: [msg("Default comment policy"), msg("Check the site comment settings."), "/comment/settings"],
  merchant: [msg("Merchant feed templates"), msg("Check the feed template and its module."), "/cms/seo?view=settings&section=merchant"],
};

type ConfigurationCheck = Awaited<ReturnType<typeof seoAuditApi.configuration>>[number];

const statuses: Record<ConfigurationKey, { healthy: string; issue: string; off?: string }> = {
  site: { healthy: msg("Site enabled"), issue: msg("Site not enabled") },
  domains: { healthy: msg("Public domain available"), issue: msg("No public domain") },
  templates: { healthy: msg("Page templates ready"), issue: msg("Page template unavailable"), off: msg("Awaiting published theme") },
  injections: { healthy: msg("Injection settings valid"), issue: msg("Invalid injection settings"), off: msg("No active injections") },
  redirects: { healthy: msg("Redirect chains valid"), issue: msg("Loop or excessive redirects"), off: msg("No applicable redirects") },
  indexnow: { healthy: msg("Key file valid"), issue: msg("Invalid key file"), off: msg("No key file linked") },
  languages: { healthy: msg("Language routing ready"), issue: msg("Language routing incomplete") },
  theme: { healthy: "Theme published", issue: msg("No published theme") },
  home: { healthy: msg("Homepage published"), issue: msg("Homepage unavailable") },
  seo: { healthy: msg("SEO recipe valid"), issue: msg("SEO recipe unavailable") },
  manifest: { healthy: msg("App name set"), issue: msg("App name missing"), off: msg("Manifest not enabled") },
  consent: { healthy: msg("Policy links valid"), issue: msg("Policy reference invalid"), off: msg("No consent policy set") },
  comments: { healthy: msg("Comments enabled"), issue: msg("Invalid comment policy"), off: msg("Comments disabled") },
  merchant: { healthy: msg("Feed templates valid"), issue: msg("Feed template unavailable"), off: msg("No feed template") },
};

export function configurationRow(check: ConfigurationCheck) {
  const [label, action, path] = settings[check.key];
  const showDescription = !["domains", "theme", "merchant"].includes(check.key);
  let to = path;
  if (check.key === "home" && check.moduleId) to = `/cms/modules/${encodeURIComponent(check.moduleId)}/entries`;
  if (check.key === "languages" && check.items.length) to = "/cms/domains";
  return {
    label, to, count: Number(check.status === "issue"),
    status: statuses[check.key][check.status] ?? msg("Not enabled"),
    action: showDescription && check.status === "issue" ? action : undefined,
    detail: showDescription ? check.items.join(", ") : undefined,
  };
}
