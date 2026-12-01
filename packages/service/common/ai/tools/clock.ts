import { s } from "@platform/schema/index.ts";
import { defineAITool } from "../contracts.ts";

export const clockNowTool = defineAITool({
  key: "common.clock.now",
  description: "Read the current instant when an answer or calculation depends on the time now. Takes no arguments. Returns UTC as iso and Unix milliseconds as unixMs.",
  input: s.object({}),
  create() {
    return async () => readClock();
  },
});

export function readClock(now = new Date()) {
  return {
    iso: now.toISOString(),
    unixMs: now.getTime(),
  };
}
