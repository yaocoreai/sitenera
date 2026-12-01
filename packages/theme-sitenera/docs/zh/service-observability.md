---
title: Service 排障与运行记录
description: 用请求 ID 找到接口故障，按任务记录区分派发、执行、回收和统计数据的问题。
---

## 从一次失败的请求开始

把发生时间、HTTP 方法、路径、状态码和 `error.code` 一起记录。Service 响应头里的 `X-Request-Id` 和 JSON 里的 `meta.requestId` 可用于对照日志。控制重现请求时，可以传入简短的 `X-Request-Id`。Service 接受 1 至 128 个 ASCII 字母、数字、点、下划线、冒号或短横线，其他值会被替换。请求 ID 只用来关联观察结果，不要放凭证、邮箱或业务明文。

```sh
curl -i -H 'X-Request-Id: config-check-01' \
  'http://localhost:3000/_/public/config/get'
```

示例故意省略必填的 `key`，用来检查请求 ID 和校验错误。只看到 404 时，先区分路由未命中和业务记录未找到。参见[路由与请求生命周期](/docs/service-routing/)。

## 接口成功但后台工作没有完成

先确认业务写入，然后按任务 ID、任务键或计划执行 ID 查后台记录。在派发端和消费端分开核对，避免把 API 已返回当成处理器已完成。

| 日志信号 | 它描述的阶段 |
| --- | --- |
| `catchup-send` | 补派发是否获队列确认。`unconfirmed` 表示接受结果未知 |
| `delivery-skipped` | 投递因为已有终态或未能领取而跳过。单条领取失败无法证明发生了重复执行 |
| `stale-recovery` | 恢复流程中成功发生的状态转换。用它判断恢复进展，再按任务记录核对具体结果 |

若可看到处理器成功，仍应检查期望写入的译文、页面或其他结果。直接任务没有持久任务记录，查生产端和消费端日志。详见[队列与 Job](/docs/service-queue/)与[定时任务](/docs/service-schedule/)。

## 查运行日志，还是查统计明细

`app.telemetry()` 是用于查询的业务明细接口，站点访问分析会用到它。Node 使用 DuckDB，Workers 使用 Cloudflare Analytics Engine。Workers 写入依赖数据集绑定，查询还需要账号和读取凭证；有写入但查询为空时，先区分新数据集尚未可查、查询凭证缺失和真正没有数据。采样结果可能标记为估计值。公开站统计见[SEO 与分析](/docs/growth/)。
