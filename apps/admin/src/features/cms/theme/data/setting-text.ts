const skippedKeys = new Set(["default", "install", "settingBinds"]);

export function collectThemeSettingTexts(value: unknown) {
  const texts: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    const text = value.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    texts.push(text);
  };
  walk(value);
  return texts;

  function walk(value: unknown) {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!isRecord(value)) return;
    add(value.label);
    if (typeof value.name === "string" && typeof value.key === "string") add(value.name);
    add(value.description);
    if (value.type === "paragraph") add(value.content);
    for (const [key, child] of Object.entries(value)) {
      if (skippedKeys.has(key)) continue;
      if (key === "columns" && Array.isArray(child)) {
        for (const column of child) {
          if (typeof column === "string") add(column);
          else walk(column);
        }
        continue;
      }
      walk(child);
    }
  }
}

export function uiPath(resolve: (value: string) => string, label: string) {
  return label.split(" / ").map((part) => {
    const text = part.trim();
    return text ? resolve(text) : part;
  }).join(" / ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
