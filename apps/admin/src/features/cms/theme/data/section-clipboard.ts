import { z } from "zod";
import type { DiySection } from "../components/types";

export type CopiedSection = Pick<DiySection, "id" | "key" | "values" | "settingBinds" | "messages">;

const clipboardType = "sitenera.theme.sections";
const sectionClipboard = z.object({
  type: z.literal(clipboardType),
  version: z.literal(1),
  sections: z.array(z.object({
    id: z.string().min(1),
    key: z.string().min(1),
    values: z.record(z.string(), z.unknown()),
    settingBinds: z.record(z.string(), z.string()).optional(),
    messages: z.record(z.string(), z.string()),
  })).min(1),
});

export function sectionClipboardText(sections: readonly CopiedSection[]) {
  return JSON.stringify({
    type: clipboardType,
    version: 1,
    sections: sections.map(({ id, key, values, settingBinds, messages }) => ({
      id, key, values, settingBinds, messages,
    })),
  });
}

export function readSectionClipboard(text: string): CopiedSection[] | undefined {
  try {
    return sectionClipboard.safeParse(JSON.parse(text)).data?.sections;
  } catch {
    return undefined;
  }
}
