import adminLogin from "../features/admin/login/agent.ts"
import adminAccount from "../features/admin/account/agent.ts"
import dashboard from "../features/dashboard/agent.ts"
import cmsWarm from "../features/cms/warm/agent.ts"
import cmsSite from "../features/cms/site/agent.ts"
import cmsDomains from "../features/cms/domains/agent.ts"
import cmsModules from "../features/cms/modules/agent.ts"
import cmsTheme from "../features/cms/theme/agent.ts"
import cmsAssets from "../features/cms/assets/agent.ts"
import cmsFiles from "../features/cms/files/agent.ts"
import cmsConsent from "../features/cms/consent/agent.ts"
import cmsManifests from "../features/cms/manifests/agent.ts"
import cmsMerchant from "../features/cms/merchant/agent.ts"
import cmsInjections from "../features/cms/injections/agent.ts"
import cmsRedirects from "../features/cms/redirects/agent.ts"
import cmsSeo from "../features/cms/seo/agent.ts"
import cmsSeoAudit from "../features/cms/seo-audit/agent.ts"
import analytics from "../features/analytics/agent.ts"
import chat from "../features/chat/agent.ts"
import comment from "../features/comment/agent.ts"
import survey from "../features/survey/agent.ts"
import member from "../features/member/agent.ts"
import guest from "../features/guest/agent.ts"
import internalCache from "../features/internal/cache/agent.ts"
import internalStorage from "../features/internal/storage/agent.ts"
import internalQueue from "../features/internal/queue/agent.ts"
import internalSchedule from "../features/internal/schedule/agent.ts"
import internalEvent from "../features/internal/event/agent.ts"
import internalConfig from "../features/internal/config/agent.ts"
import internalEmail from "../features/internal/email/agent.ts"
import internalPayment from "../features/internal/payment/agent.ts"
import internalAi from "../features/internal/ai/agent.ts"
import internalEnum from "../features/internal/enum/agent.ts"
import internalTranslation from "../features/internal/translation/agent.ts"
import internalDesign from "../features/internal/design/agent.ts"

export const agentIntroduction = `
# Sitenera Admin

> Operational guides for managing Sitenera with an Agent token. Choose a guide by task to find the workflow, affected resources, and API contract.

## Request entry points

Read the index at \`ADMIN_DOCS_URL\` from the Agent credentials panel. The Admin development server serves these documents directly. In deployed environments, send \`Authorization: Bearer <AGENT_TOKEN>\` with each index or guide request.

Send business API requests to \`SITENERA_ORIGIN\`. Management paths begin with \`/_/admin/\` and use the same Bearer header on every request. Follow the session, challenge, or ticket requirements for paths beginning with \`/_/public/\`. Omit the browser \`Origin\` header from scripted Service requests. Put query parameters in the URL and send JSON with \`Content-Type: application/json\`. Follow the endpoint contract for files and signed links.

Successful JSON responses generally have the shape \`{ data, error: null, meta: { requestId } }\`. Read the business result from \`data\`. Use the returned media type and status for file, redirect, text, and empty responses. For JSON errors, read \`error.code\`, \`error.message\`, and optional \`error.details\`. Include \`meta.requestId\` when reporting a failure.

## Resources and workflow

- **Site and domain**. Confirm the site, host, language, public status, and configuration. Domain rules determine URL and host mappings. Confirm scope for files, redirects, and injections.
- **Content module, entry, and page**. Find the module ID and type before looking up entries. Entries with a public page also have a separate page ID. Entry fields, page composition, and page SEO have their own endpoints.
- **Theme, template, and page composition**. Publishing a theme determines which layouts and templates the public site uses. Locale settings affect wording, page composition, and public URLs.
- **Asset and storage object**. Pages and fields generally refer to assets. Uploads and downloads use signed URLs.
- **Site operations**. Confirm the site, date range, target ID, or session before investigating analytics, search, chat, comments, surveys, or accounts.
- **Service operations**. Check the deployment, current state, and target IDs before working with cache, translation, AI, email, configuration, or background jobs. Confirm the environment and account for payment operations.

Read the target before writing and reuse the returned ID and revision. Read the resource again to verify a write. For public-site changes, also check the actual page or response. Re-read the target after a revision conflict. Follow asynchronous work by its task ID or status. An accepted task may still be running.

In an API contract, \`?\` marks an optional field. Business-specific shapes depend on the module, driver, or runtime data. Check the guide and the relevant read response for those fields.
`

export const agentDocuments = [
  ...adminLogin.guides,
  ...adminAccount.guides,
  ...dashboard.guides,
  ...cmsSite.guides,
  ...cmsWarm.guides,
  ...cmsDomains.guides,
  ...cmsModules.guides,
  ...cmsTheme.guides,
  ...cmsAssets.guides,
  ...cmsFiles.guides,
  ...cmsConsent.guides,
  ...cmsManifests.guides,
  ...cmsMerchant.guides,
  ...cmsInjections.guides,
  ...cmsRedirects.guides,
  ...cmsSeo.guides,
  ...cmsSeoAudit.guides,
  ...analytics.guides,
  ...chat.guides,
  ...comment.guides,
  ...survey.guides,
  ...member.guides,
  ...guest.guides,
  ...internalCache.guides,
  ...internalStorage.guides,
  ...internalQueue.guides,
  ...internalSchedule.guides,
  ...internalEvent.guides,
  ...internalConfig.guides,
  ...internalEmail.guides,
  ...internalPayment.guides,
  ...internalAi.guides,
  ...internalEnum.guides,
  ...internalTranslation.guides,
  ...internalDesign.guides,
] as const
