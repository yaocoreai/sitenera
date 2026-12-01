---
title: 资讯页评论、公开规则与后台管理
description: 按条目接入评论区，理解发布时机、身份限制和后台隐藏或删除的结果。
---

**同一条资讯在不同语言下共享评论线程。** 公开评论通过校验后立即可见。要让一条评论从公开页消失，使用隐藏或删除；后台的待处理、有用、垃圾标记用于管理分类。需要逐条预审的站点应把这项要求单独评估。

## 主题怎样接入评论区

在需要评论的文章详情模板中，给组件传入当前条目 ID。预览时传入页面预览状态。

```astro
---
import CommentThread from "@platform/theme/comment/comment.astro";
---
<CommentThread targetType="cms.entry" targetId={payload.entry.id} preview={payload.preview === true} />
```

目标也可以是站点（`cms.site`）。线程按目标类型和 ID 归属。Service 根据目标的公开状态和评论策略决定可读、可发。主题把评论作为独立请求加载，所以发布后的评论可以直接读取，资讯 HTML 不必为此重新生成。

## 后台设置怎样影响访客

| 改了什么 | 访客看到什么 |
| --- | --- |
| 全局、目标类型或单线程策略 | 线程沿层级继承身份、发帖、回复和编辑策略。关闭发帖后可继续阅读已有内容 |
| 隐藏评论 | 正文从公开结果移除，保留回复关系；管理员可恢复 |
| 删除评论 | 正文和显示名被清除，回复关系仍有占位 |
| 隐藏线程或撤下资讯 | 访客无法再从公开接口读到该线程或已不可见条目的评论 |

后台在 `/comment` 管理记录，在 `/comment/settings` 配置策略。匿名发帖使用滑块凭据和配额；访客与会员使用各自会话。

## 自定义主题要处理的接口结果

公开读取入口为 `GET /_/public/comment/thread` 与 `GET /_/public/comment/list`，匿名创建为 `POST /_/public/comment/create`。自定义界面可参考 `packages/platform/theme/comment/session.ts`。相同 `requestId` 和相同正文重送时，返回原评论，避免重复扣除验证码和配额。若内容已改，按一次新的提交处理。

已执行的用例覆盖私有条目无法公开读评论、策略继承、隐藏正文、同请求重放以及预览里的操作限制。公开页面与主题数据的交接见[页面渲染](/docs/theme-rendering/)。
