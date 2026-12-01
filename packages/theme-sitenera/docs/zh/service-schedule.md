---
title: 定时任务与心跳
description: 声明周期任务、手动验证执行，并理解暂停、恢复和部署触发器。
---

**按时钟触发的工作用 Schedule，耗时处理可交给 Job。** Cron 决定计划时间，心跳发现到期任务，执行记录说明本次运行到了哪里。

## 从一个真实的周期任务看起

`packages/service/features/chat/background.ts` 中的 `chat.activity.rollup` 用 `defineSchedule` 声明 `15 * * * *`，安排每小时第 15 分钟的 UTC 任务。它用 `defineScheduledJobHandler` 把计划时间传入 `chat.activity.close-periods` Job。计划时间用于识别本次调度；处理器以实际执行时间判断哪些统计时段已经结束。

模块通过后台任务总表接入。同步定义将任务投影到数据库。Node 单机或容器默认每 60 秒运行一次心跳；Workers 用一分钟一次的 Cron 触发。应用在心跳中找到已到期任务，再执行对应处理器或派发任务。

## 一个计划时刻如何变成一条持久任务

| 阶段 | 聊天统计任务的实际行为 |
| --- | --- |
| 注册 | 功能模块用 `defineBackgroundContribution` 贡献 Schedule 和 Job，应用从 `packages/service/app/background-modules.ts` 加载它们 |
| 触发 | Schedule 接到 `scheduledAt` 后，用 `defineScheduledJobHandler` 把计划时刻放入任务载荷 |
| 去重 | `enqueueScheduledJob` 用「Schedule 键 + 计划时刻」作为幂等键，并把追踪 ID 传入队列。同一计划时刻重复送达时复用该持久任务 |
| 执行 | Job 的处理器按声明获取数据库和遥测能力，清理过期预览，再用实际执行时间关闭已结束的统计时段 |

现有测试同时触发聊天和站点统计任务。首次各派发一条，消费后才开始关闭统计时段。重新提交同一计划时刻时没有再产生消息。这个结果解释了为什么计划时刻适合去重，而数据结算应以实际执行时间为准。

## 手动验证，再等 Cron

后台可以查看任务和执行记录。代码侧用 `app.schedule()` 取得接口，调用 `trigger` 并提供任务键、计划时间、来源和追踪 ID。收到 `runId` 时，沿执行记录核对状态，再确认目标记录已经更新。

后台的时钟开关控制单个周期任务。暂停后已领取的执行不受影响；恢复时从下一次 Cron 时刻开始。发布时检查 Cron 的时区、Node 心跳与消费者。维护既有 Workers 部署时检查 Cron 触发配置。最后验证暂停与恢复。[队列与 Job](/docs/service-queue/) · [部署](/docs/deployment/)
