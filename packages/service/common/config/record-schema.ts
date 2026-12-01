import { s } from "@platform/schema/index.ts";

export const configRecordSchema = s.object({
  key: s.string(),
  value: s.json(),
  visibility: s.enum(["private", "public"] as const),
  version: s.integer().min(1),
  updatedAt: s.string(),
});
