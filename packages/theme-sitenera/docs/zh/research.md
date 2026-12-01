# 官网定位调研

调研日期为 2026 年 11 月 28 日。论坛及 GitHub 帖子反映具体使用情境，产品能力以各项目的官方资料和 Sitenera 仓库为准。

## 第一轮 · 看成熟官网怎么建立信任

| 参考 | 官网表达 | Sitenera 的处理 |
| --- | --- | --- |
| [WordPress.org](https://wordpress.org/) | 官网先建立开源发布平台定位，再把下载、文档、主题和插件分开组织。 | 首页讲明是企业官网与资讯站 CMS，首屏提供快速开始与源码。 |
| [Ghost](https://ghost.org/) | 用创作者、出版者和企业的工作组织能力，重点清晰。 | 从页面、资讯栏目、询盘出发，把术语放在对应指南里。 |
| [Strapi](https://strapi.io/) 与 [Payload](https://payloadcms.com/) | 给结构化内容、本地化、开发者文档各自的入口。 | 用模块和条目解释可重复录入的资讯内容，文档和源码从首页可达。 |
| [Cloudflare EmDash 1.0](https://blog.cloudflare.com/emdash-cms-plugin-registry) | 以 Astro CMS、插件体系和 Cloudflare 生态建立定位。 | 把 Cloudflare 作为部署选择之一。主线是企业站内容、本地化和发布如何协同。 |

## 第二轮 · 看读者遇到的具体问题

- **每种语言上线后是否完整。** EmDash 的讨论把问题延伸至菜单、分类及对应条目。Sitenera 文档覆盖语言 URL、页面、导航、SEO 与逐语言验收。[EmDash 本地化讨论](https://github.com/emdash-cms/emdash/discussions/669)
- **性能瓶颈出现在哪条路径。** WordPress 核心团队曾分析翻译加载开销，随后发布改进。支持论坛也有特定插件组合的回归反馈。两者提示应分开看环境、冷请求、缓存命中及内容更新，不能用个案推断整个 WordPress 生态的表现。[核心团队分析](https://make.wordpress.org/core/2023/07/24/i18n-performance-analysis/) · [改进说明](https://make.wordpress.org/core/2024/02/27/i18n-improvements-6-5-performant-translations/) · [支持论坛案例](https://wordpress.org/support/topic/7-performance-regressions-in-wpml-5-0-2-string-translation-5-0-2-wcml-5-6-1/)
- **改了内容以后，什么时候访问得到。** Astro 社区对增量生成的讨论集中在路径与内容依赖。Cloudflare 的迁移分享补充了实际内容迁移视角。Sitenera 文档区分构建时 SSG、运行期 HTML 预热与按需 SSR，并给出更新后的验收步骤。[Astro 社区讨论](https://github.com/withastro/roadmap/discussions/1096) · [Cloudflare 迁移博客](https://blog.cloudflare.com/cloudflare-blog-uses-emdash/) · [Cloudflare 的 Astro 渲染指南](https://developers.cloudflare.com/workers/framework-guides/web-apps/astro/)

## 第三轮 · 用真实能力筛选卖点

1. **核心定位**是可自托管、MIT 开源的企业官网与资讯站 CMS。首屏优先回答为谁建站、后台管什么、站点部署在哪里。
2. **编辑体验**用页面、资讯、询盘、语言版本描述。AI 聚焦现有的内容起草和翻译辅助，正式发布前由编辑核对。
3. **性能**用已生成 HTML、整页缓存、按需 SSR 和指定地址的预生成解释。VPS 上的版本化静态文档按配置的规范 URL 发布。性能正文保留实际可测的 TTFB、缓存状态和发布后可见性。
4. **对标尺度**用 WordPress 的开源建站体验和 Astro 的内容交付方式帮助读者理解产品。产品页以自己的流程和文档支撑主张，扩展生态规模、迁移兼容与性能倍数留待有对应证据时再表达。

## 第四轮 · 用实际结果收紧首页和选型页

- 首页优先展示企业官网、资讯站与迁移评估的入口，品牌内容页可以参考主题迁移指南。
- 发布文件、静态缓存和动态渲染分别测量。Workers 可通过边缘优先命中跳过 R2，也可在同一实例的发布指针和正文均命中时跳过 R2。
- 最新同正文对照在同一个本地 Nginx 网关测量两条缓存路径。保留 TTFB 和完成率，并区分本机结果与公网探针。

相关产物见[实测报告](verification.md)与[性能和托管成本](comparison.md)。

仓库依据见 [CMS](../../../../docs/cms.md)、[公开 Payload](../../../../docs/cms-payload.md)、[部署](../../../../docs/deployment.md)、[AI 服务](../../../../docs/service-ai.md) 与 [翻译服务](../../../../docs/service-translation.md)。
