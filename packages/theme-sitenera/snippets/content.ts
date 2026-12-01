export const repository = "https://github.com/yaocoreai/sitenera";

export const copy = {
  zh: {
    lang: "zh-CN", other: "English", nav: ["产品", "文档", "关于"],
    skip: "跳到正文", badge: "MIT LICENSE / OPEN SOURCE",
    headline: ["用自己的 VPS，", "做自己的官网。"],
    intro: "Sitenera 是面向企业官网和资讯站的开源建站框架。开发者用自定义类型和主题交付站点，编辑在后台发布多语言内容。采用 MIT 许可，可在自己的 VPS 上运行。",
    start: "开始使用", source: "查看源码", useCasesLabel: "建站指南与实测",
    useCases: [["交付企业官网", "studio"], ["搭建资讯栏目", "content"], ["评估现有站点迁移", "migration"], ["查看实测报告", "verification"]],
    featureTitle: "定制站点，从类型到交付。",
    features: [
      ["VPS 自托管", "发布静态 HTML", "Node.js 直接交付已发布的 HTML 文件，预览和未生成的页面由 SSR 处理。访客通过 VPS 上的 Nginx 访问。", "delivery", "查看静态交付路径"],
      ["类型优先", "把业务资源接进主题", "把产品资料、询盘表单等资源定义为可引用的类型。编辑在后台选择资源，主题用同一份数据实现不同页面和区块的呈现。", "theme-types", "查看自定义类型"],
      ["主题开发", "沿用 Shopify 的主题组织方式", "用 layout、template、section 和 snippet 组织页面，用 Astro 编写组件。开发者定义区块的设置和交互，编辑在后台选用和配置区块。", "cms-theme", "查看主题结构"],
      ["内容运营", "页面和资讯持续更新", "在同一个后台维护官网页面、新闻栏目和可复用的内容字段。下一篇新闻沿用共享模板，编辑只需填写这篇的内容。", "content", "查看资讯发布流程"],
      ["多语言", "为每种语言发布", "按语言维护页面、条目和 SEO，使用独立的公开访问地址。为新市场调整用语、导航和页面内容。", "localization", "了解多语言发布"],
      ["AI 工作流", "从草稿到审核", "用 AI 辅助起草内容、生成译文和 SEO 文案。后台助手可结合当前页面和选中的记录，为运营操作提供上下文。", "automation", "查看后台助手用法"],
      ["获客与跟进", "把访问变成询盘", "在落地页接收表单，在客服对话中回答问题。运营人员可按记录核对来源、翻查对话并跟进。", "inquiries", "查看询盘流程"],
      ["SEO 与分析", "看见流量来自哪里", "管理页面索引、站点地图与重定向。结合搜索曝光、站内访问和表单转化，判断应该改进哪些页面。", "growth", "查看 SEO 与统计"],
    ],
    workflowTitle: "从一条公司新闻，到持续更新的资讯栏目",
    workflow: [
      ["先发布一条新闻", "录入标题、摘要和封面，用共享模板生成详情。下一条新闻沿用同一套结构。", "content"],
      ["面向更多读者发布", "为目标语言准备标题、正文和 SEO 描述。发布任务为配置的页面生成各语言的静态 HTML。", "localization"],
      ["看哪些内容值得继续做", "对照搜索曝光、入口页和站内访问，找出读者正在关注的主题，再决定下一批内容。", "growth"],
    ],
    projectsTitle: "先理解三个项目",
    faqTitle: "选型常见问题",
    questions: [
      ["已有 WordPress 网站，怎么评估迁移？", "先选一个代表性页面，将内容字段、公开 URL、媒体和语言版本映射到 Sitenera，再检查表单与旧链接是否需要单独处理。", "migration", "查看试迁移步骤"],
      ["如何比较 WordPress 的性能和主机月费？", "先对照同一组双语页面的缓存命中和渲染路径，再按续费、用量和维护工时算月费。", "comparison", "查看性能与成本对照"],
      ["可以自托管吗？", "可以。源码采用 MIT 许可。正式站可以从 2 核 CPU、4 GB 内存的 VPS 起步，通过 Nginx 接入 Node 单机或容器。", "deployment", "比较部署方式"],
      ["怎么确认新版页面已上线？", "用发布前后的公开地址检查页面内容，分别验证各语言。查看公开地址是否已切换到新产物。编辑预览和还未生成的页面可由服务端按需渲染。", "delivery", "验证页面更新"],
    ],
    deploy: "部署在你选的地方。",
    deployText: "从本地预览开始。正式站以 2 核 CPU、4 GB 内存的 VPS 为起步配置，在 Nginx 后运行 Node.js 或容器。",
    docs: "阅读部署指南", footer: "开源 CMS / MIT",
    aboutTitle: "关于陈工不摸鱼",
    aboutIntro: "陈工不摸鱼是 Sitenera 的开发者署名。Sitenera 从企业官网的日常工作出发：页面经常要改，新闻需要持续更新，同一篇公告也可能面向不同语言的读者。",
    aboutBody: "这个开源项目把公开站、内容管理和编辑后台放在一起。欢迎在 GitHub 提交使用场景、问题和代码，让做站与运营中的具体需求变成可讨论、可验证的改进。",
    issues: "提交反馈", docsTitle: "Sitenera 文档", toc: "文档导航",
    docsIntro: "第一次用 Sitenera，可以先发布一页。手上已经有站点，就直接进入你要解决的工作。",
    readerTitle: "你现在想做什么？",
    readerLinks: "按工作场景读文档",
    readerPaths: [
      ["开发者", "先跑通本地站点并发布一页，再理解主题、公开站和后台 API 的关系。需要排错时，可直接查请求与响应。"],
      ["建站工作室", "从一份客户官网需求出发，拆成页面、资讯栏目、主题和表单，最后按交付清单验收。"],
      ["负责官网的技术团队", "从改造现有官网或资讯站的代表页面开始，核对域名、SEO、访问性能和编辑流程，再部署上线。"],
    ],
    guideIndex: "按主题查阅",
    searchLabel: "查找指南",
    searchPlaceholder: "例如：301、预览、VPS",
    searchCount: "找到 {count} 篇指南",
    searchEmpty: "没有匹配的指南。试试更短的关键词。",
    onPage: "本页内容",
    allGuides: "全部指南",
    chapters: "继续阅读当前专题", previousChapter: "上一篇", nextChapter: "下一篇",
  },
  en: {
    lang: "en", other: "简体中文", nav: ["Product", "Docs", "About"],
    skip: "Skip to content", badge: "MIT LICENSE / OPEN SOURCE",
    headline: ["Your custom website.", "On your own VPS."],
    intro: "Sitenera is an open-source framework for company and editorial websites. Developers build with custom content types and themes, and editors publish in multiple languages. Self-host the MIT-licensed Node.js application on your own VPS.",
    start: "Get started", source: "View source", useCasesLabel: "Project guides and verified results",
    useCases: [["Deliver a company website", "studio"], ["Build a news section", "content"], ["Evaluate a site migration", "migration"], ["Read the verification report", "verification"]],
    featureTitle: "From content types to a live site.",
    features: [
      ["Self-host on a VPS", "Publish static HTML", "Node.js serves published HTML files. SSR handles previews and pages without a generated artifact. Nginx handles visitor traffic on the VPS.", "delivery", "See the static delivery path"],
      ["Type-first CMS", "Bring business resources into your theme", "Define resources such as product information or inquiry forms as referenceable types. Editors select a resource in Admin, and different pages and sections can render the same data.", "theme-types", "Explore custom types"],
      ["Theme development", "A familiar structure for Shopify theme developers", "Organize pages into layouts, templates, sections, and snippets, then build the components in Astro. Developers define section settings and interactions, and editors configure sections in Admin.", "cms-theme", "Explore the theme structure"],
      ["Content operations", "Keep pages and news current", "Maintain company pages, news sections, and reusable content fields in one admin. The next story uses the shared template, and editors only fill in what changes.", "content", "See the publishing workflow"],
      ["Localization", "Publish for each locale", "Manage pages, entries, and SEO by language, each with its own public URL. Adapt copy, navigation, and pages for new markets.", "localization", "See how localization publishes"],
      ["AI workflows", "From draft to review", "Draft content, translations, and SEO copy with AI. The Admin assistant can use the current page and selected records to support editorial work.", "automation", "Explore Admin assistance"],
      ["Lead generation", "Turn visits into inquiries", "Collect forms on landing pages and answer questions in chat. Review submission sources and conversations in the admin before following up.", "inquiries", "See the inquiry workflow"],
      ["SEO and analytics", "See where traffic comes from", "Manage indexing, sitemaps, and redirects. Use search impressions, site activity, and form conversions to decide which pages need attention.", "growth", "Explore SEO and analytics"],
    ],
    workflowTitle: "From one announcement to a news section",
    workflow: [
      ["Publish your first announcement", "Enter a title, summary, and cover image. A shared detail template gives the next announcement the same structure.", "content"],
      ["Publish for more readers", "Prepare localized titles, body copy, and search descriptions. Publishing jobs generate static HTML for configured pages and locales.", "localization"],
      ["Decide what to cover next", "Compare search impressions, entry pages, and site visits to see which topics readers are already looking for.", "growth"],
    ],
    projectsTitle: "Start with the three projects",
    faqTitle: "Before you choose",
    questions: [
      ["How do I evaluate a move from WordPress?", "Start with one representative page. Map its fields, public URL, media, and translations to Sitenera, then check whether forms and old links need separate handling.", "migration", "Follow the migration pilot"],
      ["How do I compare WordPress performance and hosting costs?", "Test the same bilingual pages on cached and rendered paths, then compare renewal fees, usage, and maintenance hours.", "comparison", "Compare performance and costs"],
      ["Can I self-host?", "Yes. The source is MIT licensed. Start production with a 2-vCPU, 4-GB VPS and run standalone Node or containers behind Nginx.", "deployment", "Compare deployment options"],
      ["How do I verify a new page version is live?", "Visit the public page before and after publishing, and check every applicable language. Check that the public URL serves the new artifact. Server rendering handles editor previews and pages that have yet to be generated.", "delivery", "Verify content freshness"],
    ],
    deploy: "Deploy on your terms.",
    deployText: "Start locally. For production, use a 2-vCPU, 4-GB VPS and run Node directly or in containers behind Nginx.",
    docs: "Read the deployment guide", footer: "OPEN-SOURCE CMS / MIT",
    aboutTitle: "About Chen",
    aboutIntro: "陈工不摸鱼 is the developer name behind Sitenera. The project grew out of everyday website work: pages change, news sections need regular updates, and the same announcement may reach readers in several languages.",
    aboutBody: "Sitenera brings the public site, content management, and editorial admin together in one open-source project. Share a use case, report an issue, or contribute code on GitHub.",
    issues: "Share feedback", docsTitle: "Sitenera docs", toc: "Documentation",
    docsIntro: "If you are new to Sitenera, start by publishing one page. If you already run a site, start with the job you need to do.",
    readerTitle: "What are you trying to do?",
    readerLinks: "Find your documentation path",
    readerPaths: [
      ["Developers", "Run a local site and publish one page, then explore how the theme, public site, and admin APIs fit together. Look up request and response details when you need them."],
      ["Website studios", "Turn a client brief into pages, a news section, a theme, and a contact form. Use the handover checklist before delivering the site."],
      ["Website engineering teams", "Pilot an improvement on a representative page. Check domains, SEO, delivery, and the editorial workflow before switching production traffic."],
    ],
    guideIndex: "Browse by topic",
    searchLabel: "Find a guide",
    searchPlaceholder: "Try 301, theme preview, or VPS",
    searchCount: "{count} matching guides",
    searchEmpty: "No guides found. Try a shorter search term.",
    onPage: "On this page",
    allGuides: "All guides",
    chapters: "Continue reading this section", previousChapter: "Previous", nextChapter: "Next",
  },
} as const;

export type Locale = keyof typeof copy;
export const locales: Locale[] = ["zh", "en"];
export const guideSections = [
  {
    label: { zh: "入门与部署", en: "Start and deploy" },
    groups: [
      { label: { zh: "认识 Sitenera", en: "Get to know Sitenera" }, guides: ["architecture", "quickstart", "studio"] },
      { label: { zh: "上线与维护", en: "Deploy and maintain" }, guides: ["migration", "theme-migration", "comparison", "verification", "deployment", "platform"] },
    ],
  },
  {
    label: { zh: "Service 框架", en: "Service framework" },
    overview: "service",
    groups: [
      { label: { zh: "基础与请求生命周期", en: "Fundamentals and request lifecycle" }, guides: ["service", "service-first-route", "service-routing", "service-controller", "service-http", "service-context", "service-auth"] },
      { label: { zh: "数据与运行环境", en: "Data and runtime" }, guides: ["service-database", "service-storage", "service-runtime", "service-observability", "service-ai"] },
      { label: { zh: "后台任务", en: "Background work" }, guides: ["service-queue", "service-events", "service-schedule"] },
    ],
  },
  {
    label: { zh: "Admin 框架", en: "Admin framework" },
    overview: "admin",
    groups: [
      { label: { zh: "页面、数据与交互", en: "Pages, data, and interactions" }, guides: ["admin", "admin-pages", "admin-data", "admin-forms"] },
      { label: { zh: "助手与管理接口", en: "Assistant and management API" }, guides: ["automation", "admin-agent", "reference"] },
    ],
  },
  {
    label: { zh: "CMS + Theme", en: "CMS + Theme" },
    overview: "cms-theme",
    groups: [
      { label: { zh: "内容模型与资讯运营", en: "Content model and editorial work" }, guides: ["cms-theme", "content", "modeling", "editorial", "media"] },
      { label: { zh: "主题、组件与渲染", en: "Themes, sections, and rendering" }, guides: ["themes", "theme-development", "theme-types", "theme-rendering", "delivery"] },
      { label: { zh: "站点运营", en: "Site operations" }, guides: ["localization", "domains", "inquiries", "comments", "growth", "seo-rendering", "consent"] },
    ],
  },
] as const;
export const slugs = guideSections.flatMap(({ groups }) => groups.flatMap(({ guides }) => [...guides]));
export const readerPaths = [
  { id: "developers", guides: ["architecture", "quickstart", "service-routing", "admin-pages", "theme-development", "reference"] },
  { id: "studios", guides: ["studio", "cms-theme", "content", "editorial", "localization", "theme-migration"] },
  { id: "engineering-teams", guides: ["migration", "comparison", "domains", "delivery", "deployment"] },
] as const;
export const paths = ["", "about", "docs", ...slugs.map((slug) => "docs/" + slug)];
export const url = (locale: Locale, path = "") => '/' + [locale === "en" ? locale : "", path].filter(Boolean).join("/") + (locale === "en" || path ? "/" : "");
