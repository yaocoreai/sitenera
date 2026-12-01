import {
  BarChart3,
  Blocks,
  ClipboardList,
  CreditCard,
  Database,
  FileSliders,
  Languages,
  LayoutDashboard,
  MessageCircle,
  MessageSquare,
  Palette,
  UserRound,
  Users,
  PanelsTopLeft,
  Puzzle,
  Table2,
} from "lucide-react";

import type { AdminSidebarMenuTemplateSection } from "@admin/common/shell/navigation";
import { IS_DEVELOPMENT } from "@admin/config/app";
import { moduleEntryNavigationProvider } from "@admin/features/cms/public";
import { msg } from "@admin/common/i18n";

export const adminNavigationTemplate: readonly AdminSidebarMenuTemplateSection[] =
  [
    {
      type: "section",
      key: "start",
      label: msg("Start"),
      children: [
        {
          type: "menu",
          key: "dashboard",
          label: msg("Dashboard"),
          href: "/dashboard",
          icon: LayoutDashboard,
        },
      ],
    },
    {
      type: "section",
      key: "content",
      label: msg("Content"),
      children: [
        {
          type: "group",
          key: "cms-site",
          label: msg("Site"),
          icon: Blocks,
          children: [
            { type: "menu", key: "cms-sites", label: msg("Site"), href: "/cms/sites" },
            { type: "menu", key: "cms-domains", label: msg("Domains"), href: "/cms/domains" },
            { type: "menu", key: "cms-redirects", label: msg("Redirects"), href: "/cms/redirects" },
            { type: "menu", key: "cms-injections", label: msg("Injections"), href: "/cms/injections" },
            { type: "menu", key: "cms-modules", label: msg("Modules"), href: "/cms/modules" },
            { type: "menu", key: "cms-files", label: msg("Files"), href: "/cms/files" },
            { type: "menu", key: "cms-warm", label: msg("Warm up"), href: "/cms/warm" },
            { type: "menu", key: "cms-seo", label: msg("SEO"), href: "/cms/seo" },
            { type: "menu", key: "cms-search-performance", label: msg("Rankings"), href: "/cms/search-performance" },
          ],
        },
        { type: "slot", key: "content-dynamic-resources" },
        {
          type: "group",
          key: "cms-appearance",
          label: msg("Appearance"),
          icon: Palette,
          children: [
            { type: "menu", key: "asset-management", label: msg("Assets"), href: "/cms/assets" },
            { type: "menu", key: "cms-themes", label: msg("Theme"), href: "/cms/themes" },
          ],
        },
      ],
    },
    {
      type: "section",
      key: "core",
      label: msg("Core"),
      children: [
        {
          type: "group",
          key: "guest",
          label: msg("Guests"),
          icon: UserRound,
          children: [
            { type: "menu", key: "guest-activity", label: msg("Statistics"), href: "/guest/activity" },
            { type: "menu", key: "guest-accounts", label: msg("Accounts"), href: "/guest/accounts" },
            { type: "menu", key: "guest-sessions", label: msg("Sessions"), href: "/guest/sessions" },
          ],
        },
        {
          type: "group",
          key: "member",
          label: msg("Members"),
          icon: Users,
          children: [
            { type: "menu", key: "member-activity", label: msg("Statistics"), href: "/member/activity" },
            { type: "menu", key: "member-accounts", label: msg("Accounts"), href: "/member/accounts" },
            { type: "menu", key: "member-sessions", label: msg("Sessions"), href: "/member/sessions" },
          ],
        },
        {
          type: "group",
          key: "cms-analytics",
          label: msg("Analytics"),
          icon: BarChart3,
          children: [
            { type: "menu", key: "cms-analytics-overview", label: msg("Overview"), href: "/cms/analytics" },
            { type: "menu", key: "cms-analytics-trends", label: msg("Trends"), href: "/cms/analytics/trends" },
            { type: "menu", key: "cms-analytics-acquisition", label: msg("Acquisition"), href: "/cms/analytics/acquisition" },
            { type: "menu", key: "cms-analytics-pages", label: msg("Pages"), href: "/cms/analytics/pages" },
            { type: "menu", key: "cms-analytics-audience", label: msg("Audience"), href: "/cms/analytics/audience" },
            { type: "menu", key: "cms-analytics-engagement", label: msg("Engagement"), href: "/cms/analytics/engagement" },
            { type: "menu", key: "cms-analytics-actions", label: msg("Actions"), href: "/cms/analytics/actions" },
            { type: "menu", key: "cms-analytics-search", label: msg("Search"), href: "/cms/analytics/search" },
            { type: "menu", key: "cms-analytics-features", label: msg("Features"), href: "/cms/analytics/features" },
            { type: "menu", key: "cms-analytics-goals", label: msg("Goals"), href: "/cms/analytics/goals" },
            { type: "menu", key: "cms-analytics-retention", label: msg("Retention"), href: "/cms/analytics/retention" },
            { type: "menu", key: "cms-analytics-experience", label: msg("Experience"), href: "/cms/analytics/experience" },
          ],
        },
      ]
    },
    {
      type: "section",
      key: "apps",
      label: msg("Apps"),
      children: [
        {
          type: "group",
          key: "cms-chat",
          label: msg("Chats"),
          icon: MessageCircle,
          children: [
            { type: "menu", key: "cms-chat-activity", label: msg("Statistics"), href: "/cms/chat/activity" },
            { type: "menu", key: "cms-chat-messages", label: msg("Messages"), href: "/cms/chat/messages" },
            { type: "menu", key: "cms-chat-submissions", label: msg("Submissions"), href: "/cms/chat/submissions" },
            { type: "menu", key: "cms-chat-conversations", label: msg("Conversations"), href: "/cms/chat/conversations" },
            { type: "menu", key: "cms-chat-settings", label: msg("Settings"), href: "/cms/chat" },
          ],
        },
        {
          type: "group",
          key: "cms-survey-group",
          label: msg("Survey"),
          icon: ClipboardList,
          children: [
            { type: "menu", key: "cms-survey-activity", label: msg("Statistics"), href: "/survey/activity" },
            { type: "menu", key: "cms-survey", label: msg("Definitions"), href: "/survey" },
            { type: "menu", key: "cms-survey-submissions", label: msg("Submissions"), href: "/survey/submissions" },
            { type: "menu", key: "cms-survey-respondents", label: msg("Respondents"), href: "/survey/respondents" },
            { type: "menu", key: "cms-survey-settings", label: msg("Settings"), href: "/survey/settings" },
          ],
        },
        {
          type: "group",
          key: "comment-group",
          label: msg("Comments"),
          icon: MessageSquare,
          children: [
            { type: "menu", key: "comment-activity", label: msg("Statistics"), href: "/comment/activity" },
            { type: "menu", key: "comment-items", label: msg("Comments"), href: "/comment" },
            { type: "menu", key: "comment-settings", label: msg("Settings"), href: "/comment/settings" },
          ],
        },
      ],
    },
    {
      type: "section",
      key: "internal",
      label: msg("System"),
      children: [
        {
          type: "group",
          key: "internal-platform",
          label: msg("Platform"),
          icon: Database,
          children: [
            { type: "menu", key: "internal-storage", label: msg("Storage"), href: "/internal/storage" },
            { type: "menu", key: "internal-email", label: msg("Email"), href: "/internal/email" },
            { type: "menu", key: "internal-ai", label: msg("AI"), href: "/internal/ai" },
            { type: "menu", key: "internal-event", label: msg("Event"), href: "/internal/event" },
            { type: "menu", key: "internal-queue", label: msg("Queue"), href: "/internal/queue" },
            { type: "menu", key: "internal-schedule", label: msg("Schedule"), href: "/internal/schedule" },
            { type: "menu", key: "internal-enum", label: msg("Enum"), href: "/internal/enum" },
            { type: "menu", key: "internal-cache", label: msg("Cache"), href: "/internal/cache" },
            { type: "menu", key: "internal-config", label: msg("Config"), href: "/internal/config" },
          ],
        },
        {
          type: "group",
          key: "internal-payment",
          label: msg("Payments"),
          icon: CreditCard,
          children: [
            { type: "menu", key: "payment-overview", label: msg("Overview"), href: "/internal/payment" },
            { type: "menu", key: "payment-checkouts", label: msg("Checkouts"), href: "/internal/payment/checkouts" },
            { type: "menu", key: "payment-charges", label: msg("Charges"), href: "/internal/payment/charges" },
            { type: "menu", key: "payment-refunds", label: msg("Refunds"), href: "/internal/payment/refunds" },
            { type: "menu", key: "payment-subscriptions", label: msg("Subscriptions"), href: "/internal/payment/subscriptions" },
            { type: "menu", key: "payment-webhooks", label: msg("Notifications"), href: "/internal/payment/webhooks" },
            { type: "menu", key: "payment-operations", label: msg("Operations"), href: "/internal/payment/operations" },
            { type: "menu", key: "payment-settings", label: msg("Settings"), href: "/internal/payment/settings" },
          ],
        },
        {
          type: "group",
          key: "internal-translation",
          label: msg("Translation"),
          icon: Languages,
          children: [
            { type: "menu", key: "internal-translation-statistics", label: msg("Statistics"), href: "/internal/translation" },
            { type: "menu", key: "internal-translation-sources", label: msg("Sources"), href: "/internal/translation/sources" },
            { type: "menu", key: "internal-translation-results", label: msg("Results"), href: "/internal/translation/results" },
          ],
        },
        ...(IS_DEVELOPMENT
          ? [
              {
                type: "group" as const,
                key: "internal-design",
                label: msg("UI Design"),
                icon: PanelsTopLeft,
                children: [
                  {
                    type: "menu" as const,
                    key: "internal-design-cms-form",
                    label: msg("CMS form"),
                    href: "/internal/design/cms-form",
                    icon: FileSliders,
                  },
                  {
                    type: "menu" as const,
                    key: "internal-design-form",
                    label: msg("Form"),
                    href: "/internal/design/form",
                    icon: PanelsTopLeft,
                  },
                  {
                    type: "menu" as const,
                    key: "internal-design-table",
                    label: msg("Table"),
                    href: "/internal/design/table",
                    icon: Table2,
                  },
                  {
                    type: "menu" as const,
                    key: "internal-design-data",
                    label: msg("Data"),
                    href: "/internal/design/data",
                    icon: Database,
                  },
                  {
                    type: "menu" as const,
                    key: "internal-design-slider-challenge",
                    label: msg("Slider challenge"),
                    href: "/internal/design/slider-challenge",
                    icon: Puzzle,
                  },
                ],
              },
            ]
          : []),
      ],
    },
  ];

export const adminNavigationProviders = [moduleEntryNavigationProvider];
