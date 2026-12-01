---
title: Service 路由与请求生命周期
description: 从路由名推导公开 HTTP 地址，理解校验、中间件、业务处理和错误定位。
---

**接一个 HTTP 接口，先定义「方法 + 访问类别.模块.动作」。** 例如 `GET public.config.get` 对应 `GET /_/public/config/get`。同一个处理器也可从进程内调用，进程内匹配使用完整路由名和明确的方法。

## 路由名如何对应地址

以已有配置读取路由为例：

```ts
defineRouteModule("config", {
  routes: [defineRoute("GET public.config.get", { handler: getConfig })],
});
```

`GET` 是方法，`public` 是访问类别，`config` 是模块，`get` 是动作。通过公开站访问时，地址为 `GET /_/public/config/get`。有多段的模块名继续按点分割。Service 路由不使用路径参数，动态输入由请求查询参数、请求体或文件承载。

## 一次调用怎样完成

1. 注册表选择模块，并在使用时加载其路由。
2. HTTP 请求进入已注册的中间件，建立请求上下文，并执行适用的认证与访问检查。
3. 处理器从对应的 query、body 或 files 读取输入，用声明的校验器验证，再调用业务用例。
4. 用例返回结果，Service 生成响应。HTTP 的 JSON 响应包含数据或错误，以及排查用的请求 ID。

进程内调用复用路由定义和中间件。它按完整的「方法 + 路由名」匹配。HTTP 匹配支持相应的 `ANY` 回退，`HEAD` 优先匹配 `GET`，进程内调用按调用名精确匹配。

## 用错误码判断请求走到了哪里

同样是 404，`route_not_found` 表示请求没有匹配到 Service 路由，`config_not_found` 表示配置控制器已经执行，但没有返回可公开读取的记录。先看 JSON 的 `error.code` 和 `meta.requestId`，再决定检查路由注册、请求输入还是业务数据。

| 响应 | 下一步 |
| --- | --- |
| 404 · `route_not_found` | 核对 Service Origin、访问类别、模块和动作 |
| 405 · `method_not_allowed` | 信息里有允许的方法，和当前 HTTP 方法逐一核对 |
| 400 · `invalid_input` | 确认参数在预期的 query、body 或 files 中，检查校验失败的字段 |
| 404 · `config_not_found` | 检查测试配置键和记录的公开状态 |

用公开配置路由跟做一次：[控制器、参数校验和响应](/docs/service-controller/)。

## 在仓库里从哪几处开始

| 要确认的事实 | 入口 |
| --- | --- |
| 模块是否已注册、何时加载 | `packages/service/app/route-modules.ts` |
| 哪个业务上下文拥有请求 | 对应上下文的 `route.ts` |
| 参数为什么被拒绝 | handler 调用的 validator 及其 query/body/files 来源 |
| 能否复用已有用例 | 对应上下文根下的 `service.ts` |

HTTP 调试时，先记录方法、URL、状态与请求 ID。要确认管理请求的认证和响应字段，读[接口技术参考](/docs/reference/)。
