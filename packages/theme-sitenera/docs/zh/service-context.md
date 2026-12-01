---
title: 依赖注入、应用上下文和请求上下文
description: 学会通过 app 获取可复用服务，通过 ctx 读取当前请求，并注册一个按需初始化的能力。
---

**当前操作者和请求参数从 `ctx` 读取；数据库和队列等依赖从 `ctx.app` 获取。** 可复用资源按应用实例管理并按需初始化，请求状态留在请求内。

## 哪些依赖由应用提供

控制器拿到的是当前请求的 `ctx`。查询参数、请求体、身份和取消信号都跟着请求走。数据库、缓存、配置和队列通过 `ctx.app` 取用。业务通过接口访问这些能力，Platform 决定实际使用的驱动。

```ts
const cache = await ctx.app.cache();
const value = await cache.get(key);
return ctx.json(value);
```

在定时任务或其他应用层代码里，直接使用传入的 `app`。需要操作者身份时，在控制器从当前请求读取，把用例实际需要的身份标识传进去。

## 什么时候注册新能力

先检查已有能力能否满足需求。只有当依赖需要应用实例管理，并且会由多个业务模块调用时，再考虑新的能力。用 `defineCapability` 声明工厂，在 `packages/service/app/capabilities.ts` 注册，并让 `AppCapabilityMethods` 暴露相同的方法契约。工厂可以调用其他能力，循环依赖会失败。

第一次访问时才初始化。并发访问共享同一个初始化结果，成功后在该应用实例上复用；初始化失败可由下次调用重试。验证新能力时，覆盖首次使用、并发访问、失败后重试，并确认请求之间没有共享操作者或请求参数。[数据库和 ORM](/docs/service-database/) · [运行时](/docs/service-runtime/)
