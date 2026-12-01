---
title: 公开页面数据、模板与区块渲染
description: 从访客 URL 追到 PagePayload，再找到真正输出 HTML 的模板、槽位和区块。
---

**公开站由 CMS 解析地址并准备页面数据，Theme 根据数据渲染 HTML。** 主题开发时，从 `PagePayload` 读取已解析的公开字段和资源。Worker 命中已发布的 SSG HTML 时直接返回产物；下面这条渲染路径用于准备 HTML，也用于需要动态渲染的请求。

## 从 URL 到页面数据

1. 公开站处理访问主机、路径和语言。CMS 以公开路由 `GET public.cms-page.get` 返回结果，公开站内可以通过 Service 运行时直接调用它。
2. 普通页面返回 `kind: "page"`。跳转、错误、站点文件、站点地图各有自己的返回类型。碰到跳转或 404 时，先查路由结果，再进入主题模板。
3. 页面结果包含模板、布局、当前条目、资源引用和 SEO。渲染层加载匹配的模板和它所需的区块。

| 你在渲染什么 | 从哪里读 |
| --- | --- |
| 当前文章的标题、正文或封面引用 | `payload.entry.fields` |
| 当前语言和路由信息 | `payload.locale`、`payload.route` |
| 页面模板、已保存的页面区块 | `payload.template`、`payload.page` |
| 已解析的公开图片、业务条目或表单 | `payload.refs`，通过主题引用读取接口使用 |

隐私字段不应进入公开页面数据。引用值也可能存在，但资源因下架或访问范围而未出现在公开数据中。渲染组件应处理找不到引用的结果。

## 一个现有页面是怎样渲染的

Lite 主题的 `packages/theme-lite/templates/page/render.astro` 接收 `PagePayload`，把它交给布局，并在布局里渲染页面的主槽位：

```astro
<Layout payload={payload}>
  <RenderSlot payload={payload} scope="page" name="page.main" />
</Layout>
```

`scope="page"` 表示从页面区块中取实例。区块通过 `useSection` 读取对应实例的字段和消息。若要全站共用一块内容，先决定应放在布局还是共享模板中，再在对应层声明槽位。[主题开发教程](/docs/theme-development/)有完整的区块示例。

## 三个看起来相似的故障

| 表现 | 最先定位 |
| --- | --- |
| 页面匹配了，但使用了错误的模板 | 核对页面的 `templateKey` 和实际加载的模板 |
| 标题能显示，图片却打不开 | 核对条目里的引用值、`payload.refs` 和最终文件地址 |
| 中文与日文出现不同的区块顺序 | 已保存的语言页面可以有独立的区块成员和顺序。核对语言版本的槽位配置 |

[实测报告](/docs/verification/)汇总已验证的公开资源和静态交付行为。若预览正确、公开页仍旧，按[静态交付指南](/docs/delivery/)区分发布版本和实时渲染。
