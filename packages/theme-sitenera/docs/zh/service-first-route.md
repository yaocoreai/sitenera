---
title: 写出第一个 Service 接口
description: 在隔离运行时中从路由声明跑到 200 响应和 400 参数错误。
---

**这个例子用 Service 的真实路由和 HTTP 网关返回 JSON。** 有 `name` 时得到 `200` 和 `Hello, Sitenera`；省略参数时得到 `400 invalid_input`，错误位置是 `query`。整个例子在进程内执行。

## 运行一个完整例子

在仓库根目录安装依赖。将下面代码保存为临时的 `first-route.mjs`，随后用仓库的别名加载器执行。

```js
import assert from "node:assert/strict";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { defineRoute } from "@service/common/route/definition.ts";
import { defineRouteModule } from "@service/common/route/module.ts";
import { defineValidator } from "@service/common/route/validator.ts";

const input = defineValidator((s) => ({
  query: s.object({
    name: s.single(s.string().trim().min(1).max(80)),
  }),
}));

const greeting = defineRouteModule("greeting", {
  routes: [
    defineRoute("GET public.greeting.read", {
      async handler(ctx) {
        const { name } = ctx.parse(input.query, ctx.query, "query");
        return ctx.json({ message: `Hello, ${name}` });
      },
    }),
  ],
});

const application = defineServiceApplication({ modules: [greeting] });
const app = createAppContext({
  platform: { deployment: "standalone", mode: "test" },
  configuration: { allowedOrigins: [] },
  secrets: {},
  capabilities: [],
});
const send = createServiceGateway(await openServiceRuntime(application, app));

const url = "https://service.example/_/public/greeting/read";
const ok = await send(new Request(url + "?name=Sitenera"));
const success = await ok.json();
assert.equal(ok.status, 200);
assert.deepEqual(success.data, { message: "Hello, Sitenera" });

const invalid = await send(new Request(url));
const failure = await invalid.json();
assert.equal(invalid.status, 400);
assert.equal(failure.error.code, "invalid_input");
assert.equal(failure.error.details.part, "query");
assert.equal(failure.meta.requestId, invalid.headers.get("x-request-id"));
console.log("200 Hello, Sitenera; 400 invalid_input (query)");
```

```sh
node --import ./apps/sitenera/tests/register-alias.mjs /path/to/first-route.mjs
```

## 源码装进正式项目时放在哪里

- `defineValidator` 声明查询字段。`s.single` 负责把单个查询值取出来。
- `defineRoute` 把方法和完整路由名绑定到处理器。`defineRouteModule` 把属于同一模块的路由放在一起。
- 示例用 `defineServiceApplication` 装配一个独立应用。在自己项目里新增模块时，通常把路由导出放进所属业务功能的 `route.ts`，并在 `packages/service/app/route-modules.ts` 按现有写法注册加载器。
- 加入业务后，把数据库读写放到对应功能的用例里。需要登录的功能先选定访问类别，再检查具体操作权限。

继续看[控制器](/docs/service-controller/)、[HTTP 契约](/docs/service-http/)和[认证授权](/docs/service-auth/)。
