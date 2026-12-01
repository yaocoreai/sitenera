---
title: 技术参考 · 页面、发布与接口
description: 查清一次请求经过哪些组件、HTML 在哪里生成，以及如何用管理 API 验证结果。
---

## 从后台界面追到一条真实接口

**后台读站点设置的公开站接口是 `GET /_/admin/cms-site/read`。** 浏览器里看到的 `/cms/sites` 是 Admin 页面地址。这两个地址分别用于打开界面和读取数据。

| 要找的代码 | 入口和职责 |
| --- | --- |
| Admin 发出的请求 | `apps/admin/src/api/modules/cms-site.ts` 中的 `cmsSiteApi.read()` 请求站点配置 |
| Service 路由 | `packages/service/features/cms/site/route.ts` 将 `GET admin.cms-site.read` 绑定到 `readSite` |
| Service 控制器 | `packages/service/features/cms/site/controller.ts` 加载数据库与配置能力，调用站点用例，并把站点记录放进 JSON 的 `data` |
| 写入规则 | 同模块的 `PATCH /_/admin/cms-site/update` 校验请求体，执行站点更新；版本冲突返回 `cms_site_conflict` |

因此，修改输入框和表单反馈时改 Admin；修改站点字段的保存规则时改 Service；修改首页怎样使用站点信息时改 Theme。前面三个代码入口也适用于从浏览器网络面板反查其他管理操作。[Admin 表单](/docs/admin-forms/) · [Service 控制器](/docs/service-controller/) · [主题数据引用](/docs/theme-types/)

## 一次请求由谁处理

Sitenera 有两个运行入口。**公开站**接收访客请求、提供页面和 Service API。**后台**是独立的应用，向公开站的 API 发送管理请求。主题只决定页面怎样呈现。它从公开页面数据中读取字段，再用布局、模板和区块输出 HTML。

| 你改了什么 | 去哪里找结果 | 先核对什么 |
| --- | --- | --- |
| 新闻标题或封面 | 条目编辑器、前台详情页 | 条目已启用，详情模板使用了该字段 |
| 所有新闻页的结构 | 共享模板 | 区块被放入实际使用的槽位，公开站使用的是已发布主题 |
| 某一种语言的内容 | 目标语言页面及翻译结果 | 地址命中的语言、源文版本及译文状态 |
| 域名、跳转或索引配置 | 公开响应、页面源代码、站点地图 | 实际访问的主机与响应状态 |

## 静态发布与访问路径

在静态发布范围内，内容保存与 HTML 上线要分别核对。后台任务生成产物并切换公开指针，前一版可在更新期间继续服务。推荐的 VPS 部署使用本地发布目录，既有 Workers 部署可使用 R2。

| 请求或状态 | 处理路径 |
| --- | --- |
| 符合条件的公开地址，已有发布版本 | VPS 的 Node.js 返回发布文件并标记 `FILE`；既有 Workers 部署还可从边缘缓存或 R2 交付 |
| 已配置静态交付，首次生成尚未完成 | 进入常规公开渲染路径；有可用缓存时可复用，否则由 SSR 生成 |
| 带有效票据的编辑器预览 | 使用预览渲染，可以看到尚未保存的编辑内容 |
| 带查询参数的页面请求 | 按页面规则处理；已配置的列表分页或受支持的推广参数可复用静态产物 |
| 已发布版本指向的产物无法读取 | 回到常规公开渲染路径。出现 `FALLBACK` 和 `no-store` 时，检查发布指针及 VPS 上的对应文件，或既有 Workers 部署中的 R2 对象 |

指定公开地址和发布目录的步骤见[部署指南](/docs/deployment/)。比较时间和缓存时见[交付与性能指南](/docs/delivery/)。

## 管理 API 的地址、认证与响应

管理 API 的基地址是公开站的 Service Origin，本地默认 `http://localhost:3000`。后台本身默认在 3001。从已登录后台发起的请求使用管理员会话。外部工具可从凭证页取得 Agent token，并用 Bearer 认证调用授权范围内的 API。

用已经安全配置的环境变量 `SITENERA_ORIGIN` 和 `AGENT_TOKEN` 读取站点配置。选择你有权访问的本机或测试环境。

```sh
curl -sS -i \
  -H "Authorization: Bearer ${AGENT_TOKEN}" \
  "${SITENERA_ORIGIN}/_/admin/cms-site/read"
```

成功的 JSON 响应包含 `data`、`error: null` 和 `meta`。失败时检查 HTTP 状态、`error.code` 和 `meta.requestId`。如果响应是后台的 HTML 登录页，先检查是不是把 3001 当成了 API 基地址。

| 表现 | 排查方向 |
| --- | --- |
| 400 | 核对字段、参数所在位置，以及更新操作要求的版本号 |
| 401 | 检查管理员会话或 Agent token 是否有效 |
| 403 | 检查账号权限；浏览器请求还要检查允许的 Origin |
| 404 或 405 | 检查 Service 主机、路径及 HTTP 方法 |
| 500 | 保留请求 ID，并从对应 Service 日志定位 |

要通过已登录后台操作当前页面，使用[后台助手](/docs/automation/)从实际页面上下文验证结果。自动化写操作完成后，重新读取记录，必要时再从公开地址核对。
