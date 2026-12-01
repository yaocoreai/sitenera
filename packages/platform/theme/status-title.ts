export function statusTitle(
  messages: Readonly<Record<string, unknown>>,
  status: number,
  defaults: Readonly<Record<string, string>>,
): string {
  const specific = text(messages[`code.${status}`]);
  if (specific !== undefined) return specific;
  const specificDefault = defaults[`code.${status}`];
  if (typeof specificDefault === "string") return specificDefault;
  const generic = text(messages["code.default"]);
  if (generic !== undefined) return generic;
  return defaults["code.default"] ?? "";
}

function text(value: unknown) {
  return typeof value === "string" ? value : undefined;
}
