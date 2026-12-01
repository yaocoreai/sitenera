import { s } from "@platform/schema/index.ts";
import { defineAITool } from "../contracts.ts";

export const idUuidTool = defineAITool({
  key: "common.id.uuid",
  description: "Generate a fresh random UUID when a new identifier is needed. Returns id. To look up an existing record, use the identifier from its source.",
  input: s.object({}),
  create() {
    return async () => ({ id: crypto.randomUUID() });
  },
});
