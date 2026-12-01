import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { colorLogLine, detailText, errorText, inlineErrorLog, log, logLine } from "../../../packages/platform/log/index.ts";
import { log as themeLog } from "../../../packages/platform/theme/log.ts";

const at = new Date(2026, 10, 1, 16, 10, 59);
const visible = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

describe("log", () => {
  it("writes one readable line", () => {
    const lines: Record<"info" | "warn" | "error", string[]> = { info: [], warn: [], error: [] };
    const original = {
      info: console.info,
      warn: console.warn,
      error: console.error,
    };
    console.info = (message?: unknown) => { lines.info.push(String(message)); };
    console.warn = (message?: unknown) => { lines.warn.push(String(message)); };
    console.error = (message?: unknown) => { lines.error.push(String(message)); };
    try {
      log.info({ module: "schedule", feature: "cycle", message: detailText({ queueReady: 0 }) });
      log.warn({ module: "queue", feature: "enqueue", message: "jobKey=mail" });
      log.error({ module: "http", feature: "request", message: "requestId=req-1", error: new Error("boom") });
      themeLog.error({ module: "theme", feature: "cms-subscribe", error: errorText("plain") });
      assert.equal(
        logLine({ module: "schedule", feature: "cycle", message: "queueReady=0" }, at),
        "16:10:59 [schedule / cycle] queueReady=0",
      );
      assert.equal(
        logLine({ module: "database", feature: "postgres" }, at),
        "16:10:59 [database / postgres]",
      );
      assert.equal(detailText({ removed: [{ path: "s3", removed: true }] }), 'removed=[{"path":"s3","removed":true}]');
    } finally {
      console.info = original.info;
      console.warn = original.warn;
      console.error = original.error;
    }

    assert.match(visible(lines.info[0] ?? ""), /^\d{2}:\d{2}:\d{2} \[schedule \/ cycle\] queueReady=0$/);
    assert.match(visible(lines.warn[0] ?? ""), /^\d{2}:\d{2}:\d{2} \[queue \/ enqueue\] jobKey=mail$/);
    assert.match(visible(lines.error[0] ?? ""), /^\d{2}:\d{2}:\d{2} \[http \/ request\] requestId=req-1 boom$/);
    assert.match(visible(lines.error[1] ?? ""), /^\d{2}:\d{2}:\d{2} \[theme \/ cms-subscribe\] plain$/);
  });

  it("keeps the browser script on the same line", () => {
    const statement = inlineErrorLog({ module: "theme", feature: "cms-subscribe" });
    const logged: string[] = [];
    const report = new Function(
      "console",
      "error",
      statement,
    ) as (console: { error(message?: unknown): void }, error: unknown) => void;
    const sink = { error(message?: unknown) { logged.push(String(message)); } };
    report(sink, new Error("boom"));
    report(sink, "plain");
    assert.match(logged[0] ?? "", /^\d{2}:\d{2}:\d{2} \[theme \/ cms-subscribe\] boom$/);
    assert.match(logged[1] ?? "", /^\d{2}:\d{2}:\d{2} \[theme \/ cms-subscribe\] plain$/);
  });

  it("colors the bracket like the dev request log", () => {
    assert.equal(
      colorLogLine("info", "16:10:59 [schedule / cycle] queueReady=0"),
      "\x1b[2m16:10:59\x1b[22m \x1b[34m[schedule / cycle]\x1b[39m queueReady=0",
    );
    assert.equal(
      colorLogLine("warn", "16:10:59 [queue / enqueue] jobKey=mail"),
      "\x1b[33m\x1b[1m16:10:59\x1b[22m [queue / enqueue]\x1b[39m jobKey=mail",
    );
    assert.equal(
      colorLogLine("error", "16:10:59 [database / postgres] boom"),
      "\x1b[31m\x1b[1m16:10:59\x1b[22m [database / postgres]\x1b[39m boom",
    );
  });
});
