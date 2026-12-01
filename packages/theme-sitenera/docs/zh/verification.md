---
title: Sitenera 实测报告
description: 核对 2026 年 11 月 30 日的仓库回归、静态交付验证和历史实验。
---

11 月 30 日在当前工作副本运行 `npm test`，共 2,581 项，2,562 项通过、19 项跳过、0 项失败。交付、HTTP、引用、表单和存储的定向命令通过 115 项。 [本轮回归记录](/reports/verification-2026-11-30.json)

日文首页的并发、Nginx 整页缓存、数据冷访、保存后首访、三副本容器故障恢复和历史公网探针见[最新性能对照](/docs/comparison/)。这些性能样本有各自的运行环境和采样日期。

## 当前静态交付回归

- **Node。** 自动测试核对发布文件、动态渲染限流和不可读产物的回退。VPS 上发布成功后，可从源站响应头确认是否由 `FILE` 路径交付。
- **Workers。** 地区版边缘优先用例中，首次填充读 R2 两次，后续边缘命中读 R2 零次。用例同时核对了新版本上线、清缓存、撤回后走动态路径。不可读产物另有 SSR 回退测试。这些是模拟绑定下的功能断言。 [静态交付与排查](/docs/delivery/)

## 历史实验

11 月 29 日归档的 SQLite 容器检查记录了以下 SQL 和 Redis 次数。每行都是该路径的一次样本，适用条件为当时的主题与缓存配置。11 月 30 日 WordPress 对比使用 MySQL，见性能报告。

| 请求 | SQL | Redis 命令 | 路径 |
| --- | ---: | ---: | --- |
| 首页冷访 | 53 | 66 | SSR |
| 首页预热后强制 SSR | 11 | 18 | SSR |
| 首页重复访问 | 0 | 1 | Redis 整页缓存 |
| 列表第 1 页 | 35 | 46 | SSR |
| 列表第 2 页 | 37 | 52 | SSR |
| 已发布首页 | 0 | 0 | `FILE` |

同一归档还记录了两个 Node 副本共享发布目录，以及单进程、渲染位上限为 1 时，32 个已发布文件请求全部成功。早期 Workerd 交付路径另有存储操作记录，当前版本的边缘优先读取次数见上面的回归结果。 [11 月 29 日路径归档](/reports/delivery-retest-2026-11-29.json) · [早期 Worker 存储记录](/reports/matched-html-delivery-2026-11-28.json)

## 复跑回归检查

在仓库根目录运行 `npm test` 检查全量。以下命令仅运行交付、HTTP、引用、表单与存储相关用例。

```sh
node --import ./apps/sitenera/tests/register-alias.mjs --test \
  apps/sitenera/tests/static-document-release.test.ts \
  apps/sitenera/tests/cms-page-html-warm.test.ts \
  apps/sitenera/tests/node-static-document-store.test.ts \
  apps/sitenera/tests/node-document-admission.test.ts \
  apps/sitenera/tests/service-http.test.ts \
  apps/sitenera/tests/cms-reference.test.ts \
  apps/sitenera/tests/survey-public.test.ts \
  apps/sitenera/tests/storage.test.ts \
  apps/sitenera/tests/public-storage-url.test.ts
```
