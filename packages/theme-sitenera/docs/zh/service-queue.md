---
title: 队列与 Job
description: 注册任务、选择投递模式，并排查从提交任务到处理器执行的各个阶段。
---

**要后台执行一项明确操作，提交一个 Job。** 需要任务记录和恢复能力时用持久投递。入队回执只表明提交阶段的结果，判断是否做完要看执行记录和最终业务变化。

## 把一项具体工作做成 Job

例如，收到一条资讯更新后，后台需要执行一项耗时处理。用 `defineJob` 声明键、载荷校验和版本，用 `defineJobHandler` 提供执行逻辑。实际示例可看 `packages/service/features/chat/background.ts`。其中 `chat.activity.close-periods` 声明持久投递，处理器声明需要数据库与遥测能力。

在所属模块导出后台贡献，沿 `packages/service/app/background-modules.ts` 接入应用。生产端获得 `await app.queue()`，再调用 `queue.enqueue({ job, payload })`。消费者还需加载对应任务定义和处理器。

| 投递 | 适用场景 | 排错入口 |
| --- | --- | --- |
| 持久 Job | 需要记录、重试或恢复的操作 | 记录、派发尝试、消费日志 |
| 直接 Job | 接受单次派发且无需持久记录的操作 | 入队错误、消费者日志 |

持久任务与业务写入同批提交时，先 `prepare`，提交包含任务记录的批次，随后 `dispatch`。用 `idempotencyKey` 时同时提供稳定的 `intentFingerprint`。只希望合并当前尚未结束的任务时，再使用 `dedupeKey`。两种键互斥。

## 发布新载荷时

给仍有在途消息的任务保留 `compatiblePayloads`，让消费者能解析旧版本。升级后先用旧载荷验证，再验证新生产者。排查“入队成功但业务没更新”，先确认消费者队列和注册键，再检查处理器的最终业务结果。[运行环境](/docs/service-runtime/) · [领域事件](/docs/service-events/)
