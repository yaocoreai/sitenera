export function splitSql(sql: string, label = "SQL") {
  const statements: string[] = [];
  let current = "";
  let index = 0;
  let quote: "'" | '"' | null = null;
  while (index < sql.length) {
    const char = sql[index] ?? "";
    if (!quote && char === "-" && sql[index + 1] === "-") {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end + 1;
      if (/\S$/.test(current) && /[^\s;]/.test(sql[index] ?? "")) current += " ";
      continue;
    }
    if (!quote && char === "/" && sql[index + 1] === "*") {
      const end = sql.indexOf("*/", index + 2);
      if (end === -1) throw new Error(`Unclosed SQL comment: ${label}`);
      const body = sql.slice(index + 2, end);
      if (/^\s*(?:ascii|mysql binary)\s*$/i.test(body) ||
          (/^\s*drop\s+index\b/i.test(current) && /^\s*table\s+[a-z_]\w*\s*$/i.test(body))) {
        current += `/*${body}*/`;
      } else if (/\S$/.test(current) && /[^\s;]/.test(sql[end + 2] ?? "")) {
        current += " ";
      }
      index = end + 2;
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) {
        if (sql[index + 1] === quote) {
          current += sql[index + 1];
          index += 2;
          continue;
        }
        quote = null;
      }
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      index += 1;
      continue;
    }
    if (char === ";") {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = "";
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  if (quote) throw new Error(`Unclosed SQL string: ${label}`);
  return statements;
}
