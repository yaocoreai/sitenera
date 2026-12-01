import { z } from "zod";

const solidColorInput = z.string().regex(/^(?:#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})|transparent)?$/)
  .describe("Solid color as #RRGGBB, #RRGGBBAA, transparent, or an empty string to clear.");

export function colorPickerAgentValue() {
  return solidColorInput;
}
