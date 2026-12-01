---
title: 数据库、ORM 和迁移
description: 用类型化查询构建器访问业务表，理解批量写入和数据库变更的执行边界。
---

**业务表通过 `app.database()` 读取，用 ORM 构建器组织类型化查询。** 多条预先确定的写入可以放在批次里；需要按读取结果决定写入时，明确并发条件和冲突处理。改已有表定义时，用编号迁移升级数据库。

## 读取一条记录

`app.database()` 获取默认数据库。ORM 构建器提供 `table`、`select`、`where` 等方法。用 `schema.define` 声明的表传给 `db.table`，可以推断字段类型。需要手写 SQL 时，使用连接的 `prepare` 和 `bind` 传值。

```ts
import { orm } from "@platform/database/builder.ts";

const database = await app.database();
const db = orm(database);
const record = await db.table("config_records").select("key").where("key", key).first();
```

额外数据源先配置名称，再用 `database.db(name)`。Node 支持 SQLite、Postgres 和 MySQL；Workers 使用 D1。共享查询以 D1 的语法和执行约定为基准。

## 多条写入怎样一起提交

`batch` 接收一组预先确定的语句。需要根据读取结果决定下一条写入时，先明确如何处理并发，例如让更新条件检查记录版本，并让调用方识别冲突。分页可用 `paginate` 将总数查询和当前页查询放在同一批次。

## 改表定义时怎样上线

业务模块拥有自己的表定义，应用汇集它们。已有数据库升级由 `database/migrations/` 下的编号 TypeScript 迁移处理。用一次空库安装和一次带旧数据的升级验证变更；重点覆盖默认值、索引、约束冲突与重复执行的结果。MySQL 的建表和改表可能隐式提交，测试失败恢复时按实际驱动验证回滚边界。[平台运行环境](/docs/platform/) · [队列与 Job](/docs/service-queue/)
