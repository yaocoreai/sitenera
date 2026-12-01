export function stripJsoncComments(config: string): string {
  let result = "";
  let index = 0;
  let quoted = false;
  while (index < config.length) {
    const char = config[index];
    const next = config[index + 1];
    if (quoted) {
      result += char;
      if (char === "\\") {
        if (next !== undefined) result += next;
        index += next === undefined ? 1 : 2;
        continue;
      }
      if (char === '"') quoted = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      quoted = true;
      result += char;
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      index += 2;
      while (index < config.length && config[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < config.length && !(config[index] === "*" && config[index + 1] === "/")) index += 1;
      index = Math.min(index + 2, config.length);
      continue;
    }
    result += char;
    index += 1;
  }
  return result;
}

export function jsoncHasProperty(config: string, property: string): boolean {
  const source = stripJsoncComments(config);
  let index = 0;
  while (index < source.length) {
    if (source[index] !== '"') {
      index += 1;
      continue;
    }
    const value = readJsonString(source, index);
    index = value.next;
    let cursor = index;
    while (cursor < source.length && isJsonSpace(source[cursor])) cursor += 1;
    if (value.text === property && source[cursor] === ":") return true;
  }
  return false;
}

function readJsonString(source: string, index: number): { text: string; next: number } {
  let text = "";
  let cursor = index + 1;
  while (cursor < source.length) {
    const char = source[cursor];
    if (char === "\\") {
      const escaped = source[cursor + 1];
      if (escaped === undefined) return { text, next: source.length };
      text += escaped;
      cursor += 2;
      continue;
    }
    if (char === '"') return { text, next: cursor + 1 };
    text += char;
    cursor += 1;
  }
  return { text, next: cursor };
}

function isJsonSpace(char: string): boolean {
  return char === " " || char === "\n" || char === "\r" || char === "\t";
}
