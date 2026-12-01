import type { AdminAgentRoute } from "../common/agent/pages.ts"

export const adminAgentRoutes = [
  {
    path: "/dashboard",
    loadPage: () => import("@admin/features/dashboard/pages/dashboard-page"),
    loadAgent: () => import("../features/dashboard/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/member/activity",
    loadPage: () => import("@admin/features/member/pages/member-activity-page"),
    loadAgent: () => import("../features/member/agent.ts").then((module) => module.activityAgent),
  },
  {
    path: "/member/accounts",
    loadPage: () => import("@admin/features/member/pages/member-accounts-page"),
    loadAgent: () => import("../features/member/agent.ts").then((module) => module.accountsAgent),
  },
  {
    path: "/member/sessions",
    loadPage: () => import("@admin/features/member/pages/member-sessions-page"),
    loadAgent: () => import("../features/member/agent.ts").then((module) => module.sessionsAgent),
  },
  {
    path: "/guest/activity",
    loadPage: () => import("@admin/features/guest/pages/guest-activity-page"),
    loadAgent: () => import("../features/guest/agent.ts").then((module) => module.activityAgent),
  },
  {
    path: "/guest/accounts",
    loadPage: () => import("@admin/features/guest/pages/guest-accounts-page"),
    loadAgent: () => import("../features/guest/agent.ts").then((module) => module.accountsAgent),
  },
  {
    path: "/guest/sessions",
    loadPage: () => import("@admin/features/guest/pages/guest-sessions-page"),
    loadAgent: () => import("../features/guest/agent.ts").then((module) => module.sessionsAgent),
  },
  {
    path: "/cms/sites",
    loadPage: () => import("@admin/features/cms/site/pages/site-management-page"),
    loadAgent: () => import("../features/cms/site/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/warm",
    loadPage: () => import("@admin/features/cms/warm/site-warm-page"),
    loadAgent: () => import("../features/cms/warm/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/domains",
    loadPage: () => import("@admin/features/cms/domains/pages/domain-management-page"),
    loadAgent: () => import("../features/cms/domains/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/modules",
    loadPage: () => import("@admin/features/cms/modules/pages/site-module-management-page"),
    loadAgent: () => import("../features/cms/modules/agent.ts").then((module) => module.modulesAgent),
  },
  {
    path: "/cms/modules/:moduleId/entries",
    loadPage: () => import("@admin/features/cms/modules/pages/site-module-entry-management-page"),
    loadAgent: () => import("../features/cms/modules/agent.ts").then((module) => module.entriesAgent),
  },
  {
    path: "/cms/themes",
    loadPage: () => import("@admin/features/cms/theme/pages/theme-management-page"),
    loadAgent: () => import("../features/cms/theme/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/themes/:themeId/edit",
    layout: "workspace",
    loadPage: () => import("@admin/features/cms/theme/pages/editor-page"),
    loadAgent: () => import("../features/cms/theme/agent.ts").then((module) => module.editorAgent),
  },
  {
    path: "/cms/sync",
    loadPage: () => import("@admin/features/cms/sync/pages/sync-page"),
    loadAgent: () => import("../features/cms/modules/agent.ts").then((module) => module.syncAgent),
  },
  {
    path: "/cms/files",
    loadPage: () => import("@admin/features/cms/files/pages/site-file-management-page"),
    loadAgent: () => import("../features/cms/files/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/assets",
    loadPage: () => import("@admin/features/cms/assets/pages/asset-management-page"),
    loadAgent: () => import("../features/cms/assets/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/seo",
    loadPage: () => import("@admin/features/cms/seo/pages/seo-management-page"),
    loadAgent: () => import("../features/cms/seo/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/search-performance",
    loadPage: () => import("@admin/features/analytics/pages/search-performance-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.searchPerformanceAgent),
  },
  {
    path: "/cms/chat",
    loadPage: () => import("@admin/features/chat/pages/chat-settings-page"),
    loadAgent: () => import("../features/chat/agent.ts").then((module) => module.settingsAgent),
  },
  {
    path: "/cms/chat/activity",
    loadPage: () => import("@admin/features/chat/pages/chat-activity-page"),
    loadAgent: () => import("../features/chat/agent.ts").then((module) => module.activityAgent),
  },
  {
    path: "/cms/chat/messages",
    loadPage: () => import("@admin/features/chat/pages/chat-messages-page"),
    loadAgent: () => import("../features/chat/agent.ts").then((module) => module.messagesAgent),
  },
  {
    path: "/cms/chat/conversations",
    loadPage: () => import("@admin/features/chat/pages/chat-conversations-page"),
    loadAgent: () => import("../features/chat/agent.ts").then((module) => module.conversationsAgent),
  },
  {
    path: "/cms/chat/submissions",
    loadPage: () => import("@admin/features/chat/pages/chat-submissions-page"),
    loadAgent: () => import("../features/chat/agent.ts").then((module) => module.submissionsAgent),
  },
  {
    path: "/cms/analytics",
    loadPage: () => import("@admin/features/analytics/pages/analytics-overview-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.overviewAgent),
  },
  {
    path: "/cms/analytics/trends",
    loadPage: () => import("@admin/features/analytics/pages/analytics-trends-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.trendsAgent),
  },
  {
    path: "/cms/analytics/pages",
    loadPage: () => import("@admin/features/analytics/pages/analytics-pages-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.pagesAgent),
  },
  {
    path: "/cms/analytics/acquisition",
    loadPage: () => import("@admin/features/analytics/pages/analytics-acquisition-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.acquisitionAgent),
  },
  {
    path: "/cms/analytics/audience",
    loadPage: () => import("@admin/features/analytics/pages/analytics-audience-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.audienceAgent),
  },
  {
    path: "/cms/analytics/engagement",
    loadPage: () => import("@admin/features/analytics/pages/analytics-engagement-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.engagementAgent),
  },
  {
    path: "/cms/analytics/actions",
    loadPage: () => import("@admin/features/analytics/pages/analytics-actions-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.actionsAgent),
  },
  {
    path: "/cms/analytics/search",
    loadPage: () => import("@admin/features/analytics/pages/analytics-search-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.searchAgent),
  },
  {
    path: "/cms/analytics/features",
    loadPage: () => import("@admin/features/analytics/pages/analytics-features-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.featuresAgent),
  },
  {
    path: "/cms/analytics/goals",
    loadPage: () => import("@admin/features/analytics/pages/analytics-goals-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.goalsAgent),
  },
  {
    path: "/cms/analytics/retention",
    loadPage: () => import("@admin/features/analytics/pages/analytics-retention-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.retentionAgent),
  },
  {
    path: "/cms/analytics/experience",
    loadPage: () => import("@admin/features/analytics/pages/analytics-experience-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.experienceAgent),
  },
  {
    path: "/cms/analytics/technology",
    loadPage: () => import("@admin/features/analytics/pages/analytics-technology-page"),
    loadAgent: () => import("../features/analytics/agent.ts").then((module) => module.technologyAgent),
  },
  {
    path: "/cms/injections",
    loadPage: () => import("@admin/features/cms/injections/pages/injection-management-page"),
    loadAgent: () => import("../features/cms/injections/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/cms/redirects",
    loadPage: () => import("@admin/features/cms/redirects/pages/redirect-management-page"),
    loadAgent: () => import("../features/cms/redirects/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/survey/activity",
    loadPage: () => import("@admin/features/survey/pages/survey-activity-page"),
    loadAgent: () => import("../features/survey/agent.ts").then((module) => module.activityAgent),
  },
  {
    path: "/survey",
    loadPage: () => import("@admin/features/survey/pages/survey-definitions-page"),
    loadAgent: () => import("../features/survey/agent.ts").then((module) => module.definitionsAgent),
  },
  {
    path: "/survey/settings",
    loadPage: () => import("@admin/features/survey/pages/survey-settings-page"),
    loadAgent: () => import("../features/survey/agent.ts").then((module) => module.settingsAgent),
  },
  {
    path: "/survey/respondents",
    loadPage: () => import("@admin/features/survey/pages/survey-respondents-page"),
    loadAgent: () => import("../features/survey/agent.ts").then((module) => module.respondentsAgent),
  },
  {
    path: "/survey/submissions",
    loadPage: () => import("@admin/features/survey/pages/survey-submissions-page"),
    loadAgent: () => import("../features/survey/agent.ts").then((module) => module.submissionsAgent),
  },
  {
    path: "/comment",
    loadPage: () => import("@admin/features/comment/pages/comment-page"),
    loadAgent: () => import("../features/comment/agent.ts").then((module) => module.moderationAgent),
  },
  {
    path: "/comment/activity",
    loadPage: () => import("@admin/features/comment/pages/comment-activity-page"),
    loadAgent: () => import("../features/comment/agent.ts").then((module) => module.activityAgent),
  },
  {
    path: "/comment/settings",
    loadPage: () => import("@admin/features/comment/pages/comment-settings-page"),
    loadAgent: () => import("../features/comment/agent.ts").then((module) => module.settingsAgent),
  },
  {
    path: "/account/profile",
    loadPage: () => import("@admin/features/admin/account/pages/account-profile-page"),
    loadAgent: () => import("../features/admin/account/agent.ts").then((module) => module.profileAgent),
  },
  {
    path: "/account/credentials",
    loadPage: () => import("@admin/features/admin/account/pages/account-credentials-page"),
    loadAgent: () => import("../features/admin/account/agent.ts").then((module) => module.credentialsAgent),
  },
  {
    path: "/internal/cache",
    loadPage: () => import("@admin/features/internal/cache/pages/cache-page"),
    loadAgent: () => import("../features/internal/cache/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/storage",
    loadPage: () => import("@admin/features/internal/storage/pages/storage-page"),
    loadAgent: () => import("../features/internal/storage/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/queue",
    loadPage: () => import("@admin/features/internal/queue/pages/queue-page"),
    loadAgent: () => import("../features/internal/queue/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/schedule",
    loadPage: () => import("@admin/features/internal/schedule/pages/schedule-page"),
    loadAgent: () => import("../features/internal/schedule/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/event",
    loadPage: () => import("@admin/features/internal/event/pages/event-page"),
    loadAgent: () => import("../features/internal/event/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/config",
    loadPage: () => import("@admin/features/internal/config/pages/config-management-page"),
    loadAgent: () => import("../features/internal/config/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/email",
    loadPage: () => import("@admin/features/internal/email/pages/email-page"),
    loadAgent: () => import("../features/internal/email/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/payment",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-overview-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.overviewAgent),
  },
  {
    path: "/internal/payment/checkouts",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-checkouts-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.checkoutsAgent),
  },
  {
    path: "/internal/payment/charges",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-charges-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.chargesAgent),
  },
  {
    path: "/internal/payment/refunds",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-refunds-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.refundsAgent),
  },
  {
    path: "/internal/payment/subscriptions",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-subscriptions-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.subscriptionsAgent),
  },
  {
    path: "/internal/payment/webhooks",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-webhooks-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.webhooksAgent),
  },
  {
    path: "/internal/payment/operations",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-operations-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.operationsAgent),
  },
  {
    path: "/internal/payment/settings",
    loadPage: () => import("@admin/features/internal/payment/pages/payment-settings-page"),
    loadAgent: () => import("../features/internal/payment/agent.ts").then((module) => module.settingsAgent),
  },
  {
    path: "/internal/ai",
    loadPage: () => import("@admin/features/internal/ai/pages/ai-page"),
    loadAgent: () => import("../features/internal/ai/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/enum",
    loadPage: () => import("@admin/features/internal/enum/pages/enum-management-page"),
    loadAgent: () => import("../features/internal/enum/agent.ts").then((module) => module.pageAgent),
  },
  {
    path: "/internal/translation",
    loadPage: () => import("@admin/features/internal/translation/pages/translation-overview-page"),
    loadAgent: () => import("../features/internal/translation/agent.ts").then((module) => module.overviewAgent),
  },
  {
    path: "/internal/translation/sources",
    loadPage: () => import("@admin/features/internal/translation/pages/translation-sources-page"),
    loadAgent: () => import("../features/internal/translation/agent.ts").then((module) => module.sourcesAgent),
  },
  {
    path: "/internal/translation/results",
    loadPage: () => import("@admin/features/internal/translation/pages/translation-results-page"),
    loadAgent: () => import("../features/internal/translation/agent.ts").then((module) => module.resultsAgent),
  },
  {
    path: "/internal/design/form",
    loadPage: () => import("@admin/features/internal/design/pages/form-demo-page"),
    loadAgent: () => import("../features/internal/design/agent.ts").then((module) => module.formAgent),
  },
  {
    path: "/internal/design/cms-form",
    loadPage: () => import("@admin/features/internal/design/pages/cms-form-demo-page"),
    loadAgent: () => import("../features/internal/design/agent.ts").then((module) => module.cmsFormAgent),
  },
  {
    path: "/internal/design/table",
    loadPage: () => import("@admin/features/internal/design/pages/table-demo-page"),
    loadAgent: () => import("../features/internal/design/agent.ts").then((module) => module.tableAgent),
  },
  {
    path: "/internal/design/data",
    loadPage: () => import("@admin/features/internal/design/pages/data-demo-page"),
    loadAgent: () => import("../features/internal/design/agent.ts").then((module) => module.dataAgent),
  },
  {
    path: "/internal/design/slider-challenge",
    loadPage: () => import("@admin/features/internal/design/pages/slider-challenge-demo-page"),
    loadAgent: () => import("../features/internal/design/agent.ts").then((module) => module.sliderChallengeAgent),
  },
] satisfies readonly AdminAgentRoute[]
