---
title: 控制器、参数校验和响应
description: 用现有的配置读取处理器理解如何接收输入、调用用例并返回可排查的响应。
---

**控制器负责校验输入、调用业务和返回响应。** 可复用的业务规则放在所属模块的用例里。下面沿一个配置读取请求，看它如何分别返回数据、参数错误和找不到记录。

## 从一个已有的处理器开始

Service 路由通过 `handler` 绑定控制器函数。公开配置读取路由 `GET /_/public/config/get` 绑定了 `getConfig`。它先调用 `ctx.parse(configValidator.query, ctx.query, "query")`，再从 `ctx.app.config()` 取得配置能力。读取到允许公开的记录后，用 `ctx.json(...)` 返回。

| 该在哪里处理 | 例子 |
| --- | --- |
| 校验器 | 定义查询参数 `key` 的格式 |
| 控制器 | 选择参数来源、调用配置能力、把找不到的记录转换成 404 |
| 业务能力 | 查找可公开的配置记录 |
| 传输层 | 将成功或失败结果包装成 HTTP 响应 |

## 先测错误，再测成功

对已运行的本地公开站发送下面的请求，把端口换成你的 Service Origin。

```sh
curl -i 'http://localhost:3000/_/public/config/get'
```

省略 `key` 时，处理器校验会返回 400 和 `invalid_input`，错误详情定位到 `query`。随后加一个符合格式且已公开的测试配置键，验证成功响应的 `data`。再试一个不存在的键，预期为 404 和 `config_not_found`。记录 `meta.requestId`，从日志追踪同一次请求。

写控制器时，先确定请求属于哪个访问类别，再选 `query`、`body` 或 `files` 作为输入。把需要复用的业务操作放在对应上下文的用例里。对格式错误、找不到记录、访问被拒绝分别验证。[路由](/docs/service-routing/) · [认证与授权](/docs/service-auth/)

客户端需要核对参数位置、文件或流式结果时，见[HTTP 请求与响应契约](/docs/service-http/)。
