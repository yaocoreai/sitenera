import assert from "node:assert/strict";
import type { Database } from "@platform/capability/contracts.ts";

export function withD1ParameterLimit(database: Database): Database {
  return new Proxy(database, {
    get(target, property, receiver) {
      if (property !== "prepare") return Reflect.get(target, property, receiver);
      return (sql: string) => {
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(inner, key, innerReceiver) {
            if (key !== "bind") return Reflect.get(inner, key, innerReceiver);
            return (...values: unknown[]) => {
              assert.ok(values.length <= 100, `D1 parameter limit exceeded: ${values.length}`);
              return inner.bind(...values);
            };
          },
        });
      };
    },
  });
}
