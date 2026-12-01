---
title: 三个项目如何组成 Sitenera
description: 先看 Service、Admin 和 CMS + Theme 的职责，再选择你需要深入的文档。
---

**改业务规则去 Service，改编辑体验去 Admin，改内容结构或页面展示去 CMS + Theme。** 生产中公开站组合 Service 和主题，Admin 单独运行并通过 HTTP 调用 Service。下面用发布新闻说明数据在哪一层改变。

## 先跟着一篇新闻走一遍

编辑在 **Admin** 填新闻标题、正文和封面。Admin 通过 HTTP 把操作交给 **Service**，由 Service 校验请求并保存业务数据。访客打开新闻地址时，**CMS + Theme** 负责把相应内容交付为页面：CMS 提供字段、公开 URL 和引用数据，主题决定这些数据怎样出现在布局、模板和区块里。

```mermaid
flowchart LR
  accTitle: 编辑在 Admin 保存资讯，Service 校验并写入，CMS 提供公开页面数据，Theme 渲染页面
  A["Admin 编辑资讯"]
  B["Service 校验并保存"]
  C["CMS 组装公开页面数据"]
  D["Theme 渲染页面"]
  A --> B --> C --> D
```

| 你要改什么 | 项目入口 | 常见的第一步 |
| --- | --- | --- |
| 业务校验、API、存储或后台任务 | [Service 框架](/docs/service/) | 核对请求契约和业务模块 |
| 编辑界面、列表、筛选或助手操作 | [Admin 框架](/docs/admin/) | 找到路由、页面与数据请求 |
| 资讯栏目、字段模型、页面布局或公开渲染 | [CMS + Theme](/docs/cms-theme/) | 确认模块、模板与公开页面数据 |

## 代码边界和部署边界

Service 实现位于 `packages/service`，Admin 位于 `apps/admin`。CMS 的业务实现位于 Service 的 CMS 上下文。主题通过 `packages/platform/theme` 的契约工作，默认实现位于 `packages/theme`。`apps/sitenera` 将 Service、平台运行时及选定的主题组合成公开站；Admin 独立构建，通过公开站的 `/_/*` 接口操作数据。

这三个项目层次对应不同开发任务。产品部署时通常得到公开站与 Admin 两个应用入口。运行时驱动由 Platform 提供，例如 Node 和 Workers 可采用不同的数据库与缓存实现。

## 保存、预览和访客访问在哪里分开

- **保存**通过 Service 业务用例写入数据。
- **预览**用票据加载预览数据，可以显示尚未保存的编辑。
- **公开访问**读取已发布内容。在推荐的 VPS 部署上，Node.js 优先交付已发布的本地 HTML 文件。预览和首次发布尚无可用产物等情况沿用常规渲染路径。

想实际操作，先[发布第一篇页面](/docs/quickstart/)。想看网络请求，读 [Service 路由生命周期](/docs/service-routing/)。
