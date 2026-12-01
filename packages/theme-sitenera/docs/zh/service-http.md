---
title: Service HTTP 请求与响应契约
description: 在接入客户端前，确认参数位置、内容类型、错误结构和流式响应的读取方式。
---

**调用普通 JSON 接口时，按 HTTP 状态和 `error.code` 处理结果，从 `data` 读取成功数据。** 文件、跳转和流式接口使用各自的响应类型。进程内调用共享处理器，直接拿到结果对象和响应头。

## 请求参数放在哪里

| 输入类型 | 控制器读取位置 | 传输规则 |
| --- | --- | --- |
| URL 查询参数 | `ctx.query` | 重复参数按出现顺序保留。单值字段通常用 `s.single` |
| JSON 或表单 | `ctx.body` | 传入正确的 `Content-Type`。普通 GET、HEAD 不读取请求体 |
| Multipart 文件 | `ctx.files` | 文本字段仍在 body。解析上限为总计 16 MiB、32 个分段，其中文本最多 1 MiB |
| 需要原始字节的请求 | `ctx.rawBody` | 路由显式声明 `rawBody: true`。应用读取原始字节进行后续处理 |

JSON、普通文本、URL 编码表单和原始字节的读取上限是 1 MiB。未知媒体类型的非空请求体可以作为流交给处理器。控制器用 `ctx.parse` 明确校验 query、body 或 files。校验失败时响应会指出哪个请求部分不合法，并列出字段问题。

## 调用端怎样处理返回值

- JSON 成功响应包含 `data`、`error: null`、`meta`。失败时 `data` 为 null，按状态和错误码处理。用 `meta.requestId` 对照响应头的 `X-Request-Id`。
- 404 的 `route_not_found` 排查路由。405 的 `method_not_allowed` 查看 `error.details.allow`。403 的 `origin_forbidden` 检查浏览器请求的 Origin 和允许来源配置。
- 文件和文本按其媒体类型读取。重定向检查 `Location`，空响应按状态处理。对 HEAD 保留状态和响应头即可。
- 对 NDJSON 逐行解析事件。数据可能已经输出后才遇到错误；收到 `type: "error"` 时结束当前读取并处理错误码。需要等待完整结果时，按事件类型识别最终完成。

## HTTP 与进程内调用的差别

通过 HTTP 时，网关解析请求体并把处理结果转换成 HTTP 响应。进程内通过 `runtime.call` 提供已经准备好的参数，返回 `{ result, headers }`。处理器的失败会抛出 `ServiceFailure`。调试一个路由时，两种入口分别核对参数形态与错误处理。

Service HTTP 测试已覆盖表单和 multipart 解析、原始请求体、JSON 信封和 NDJSON 失败事件。[实测报告](/docs/verification/) · [路由](/docs/service-routing/) · [控制器](/docs/service-controller/)
