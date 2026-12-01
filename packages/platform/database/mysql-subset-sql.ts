const stopWords = new Set([
  "select",
  "from",
  "where",
  "and",
  "or",
  "set",
  "values",
  "by",
  "on",
  "having",
  "join",
  "left",
  "right",
  "inner",
  "outer",
  "cross",
  "natural",
  "full",
  "group",
  "order",
  "limit",
  "offset",
  "union",
  "except",
  "intersect",
  "returning",
  "as",
  "into",
  "update",
  "delete",
  "insert",
  "replace",
  "ignore",
  "table",
  "index",
  "distinct",
  "all",
  "not",
  "like",
  "glob",
  "between",
  "is",
  "in",
  "exists",
  "collate",
]);

const clauseWords = new Set([
  "where",
  "group",
  "order",
  "limit",
  "offset",
  "union",
  "join",
  "left",
  "right",
  "inner",
  "outer",
  "cross",
  "natural",
  "full",
  "on",
  "set",
  "having",
  "returning",
  "window",
]);

export function translateSqliteSubsetSqlForMysql(sql: string): string {
  const statements = splitStatements(sql);
  if (statements.length !== 1) {
    throw new Error("SQLite subset statement expanded into multiple MySQL statements");
  }
  let next = statements[0] ?? "";
  if (/^\s*pragma\b/i.test(stripLeadingTrivia(next))) {
    throw new Error("SQLite PRAGMA cannot be translated to MySQL");
  }
  const dropped = rewriteDropIndex(next);
  if (dropped !== next) return dropped;
  next = rewriteCreateIndexIfNotExists(next);
  if (/^\s*create\s+trigger\b/i.test(stripLeadingTrivia(next))) {
    throw new Error("SQLite trigger cannot be translated to MySQL");
  }
  next = rewriteColumnAttributes(next);
  if (/^\s*create\s+table\b/i.test(stripLeadingTrivia(next))) {
    next = next.replace(/^(\s*[a-z_][a-z0-9_]*\s+text\s+(?:not\s+null\s+)?)default\s+('(?:[^']|'')*')/gim, "$1DEFAULT ($2)");
  }
  if (/^\s*(?:create\s+table|alter\s+table)\b/i.test(stripLeadingTrivia(next))) {
    const columns = /(?:[(,]|\badd\s+column)\s*(?:[a-z_]\w*|"(?:[^"]|"")+")\s+(text|blob)\b/gi;
    const masked = maskStringsAndComments(next);
    next = next.replace(columns, (declaration: string, type: string, offset: number) => {
      const start = declaration.length - type.length;
      if (masked.slice(offset + start, offset + declaration.length) !== type) return declaration;
      return declaration.slice(0, start) + "LONG" + type.toUpperCase();
    });
  }
  next = rewriteSqliteMaster(next);
  if (/\bsqlite_master\b/i.test(maskStringsAndComments(next))) {
    throw new Error("SQLite catalog query cannot be translated to MySQL");
  }
  next = rewriteInsertOr(next);
  next = rewriteOnConflict(next);
  next = rewritePartialIndex(next);
  next = rewriteSqliteCalls(next);
  next = rewriteConcatenations(next);
  rejectRowid(next);
  next = rewriteBinaryCollation(next);
  if (/^\s*create\s+table\b/i.test(stripLeadingTrivia(next))) {
    next = next.replace(/(\bcharset\s+ascii\b[^,\n]*\bcollate\s+)utf8mb4_bin\b/gi, "$1ascii_bin");
  }
  return quoteReservedIdentifiers(next);
}

function quoteReservedIdentifiers(sql: string) {
  let output = "", previous = "";
  for (let index = 0; index < sql.length;) {
    if (sql[index] === '"') {
      const quoted = readQuoted(sql, index, '"');
      output += `\`${quoted.text.slice(1, -1).replaceAll('""', '"').replaceAll('`', '``')}\``;
      index = quoted.next; previous = ""; continue;
    }
    const skipped = skipLiteral(sql, index);
    if (skipped > index) { output += sql.slice(index, skipped); index = skipped; continue; }
    if (sql[index] === "`") {
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === "`" && sql[end + 1] !== "`") { end++; break; }
        if (sql[end] === "`") end++;
        end++;
      }
      output += sql.slice(index, end); index = end; previous = ""; continue;
    }
    if (isIdentifierStart(sql[index] ?? "")) {
      const word = readIdentifier(sql, index);
      const lower = word.text.toLowerCase();
      const reserved = lower === "match" || (lower === "key" && !["primary", "foreign", "duplicate"].includes(previous));
      output += reserved ? `\`${word.text}\`` : word.text;
      previous = lower; index = word.next; continue;
    }
    if (!/\s/.test(sql[index]!)) previous = "";
    output += sql[index]; index++;
  }
  return output;
}

function rewriteCreateIndexIfNotExists(sql: string) {
  return sql.replace(/^(\s*create\s+(?:unique\s+)?index)\s+if\s+not\s+exists\b/i, "$1");
}

function rewriteDropIndex(sql: string) {
  const leading = stripLeadingTrivia(maskStringsAndComments(sql));
  if (!/^\s*drop\s+index\b/i.test(leading)) return sql;
  const table = /\/\*\s*table\s+([A-Za-z_][A-Za-z0-9_]*)\s*\*\//i.exec(sql);
  const name = /^\s*drop\s+index\s+(?:if\s+exists\s+)?(`[^`]+`|"[^"]+"|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)/i.exec(
    leading,
  );
  if (!table?.[1] || !name?.[1]) {
    throw new Error("DROP INDEX cannot be translated to MySQL without an index name and a table comment");
  }
  return `alter table ${table[1]} drop index ${name[1]}`;
}

function rewriteColumnAttributes(sql: string) {
  return sql.replace(/VARCHAR\((\d+)\)\s*\/\*\s*(ascii|mysql binary)\s*\*\//gi, (_match, length: string, attribute: string) =>
    attribute.toLowerCase() === "ascii"
      ? `VARCHAR(${length}) CHARSET ascii`
      : `VARCHAR(${length}) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`);
}

function rewriteBinaryCollation(sql: string) {
  let output = "";
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    if (isIdentifierStart(sql[index] ?? "")) {
      const word = readIdentifier(sql, index);
      const next = peekIdentifier(sql, word.next);
      if (word.text.toLowerCase() === "collate" && next?.text.toLowerCase() === "binary") {
        output += "collate utf8mb4_bin";
        index = next.next;
        continue;
      }
      output += word.text;
      index = word.next;
      continue;
    }
    output += sql[index] ?? "";
    index += 1;
  }
  return output;
}

function splitStatements(sql: string) {
  const statements: string[] = [];
  let start = 0;
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      index = skipped;
      continue;
    }
    if (sql[index] === ";") {
      const statement = sql.slice(start, index).trim();
      if (statement) statements.push(statement);
      start = index + 1;
    }
    index += 1;
  }
  const tail = sql.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function rewriteInsertOr(sql: string) {
  return sql.replace(
    /^(\s*)insert\s+or\s+(ignore|replace)\b/i,
    (_match, lead: string, mode: string) =>
      mode.toLowerCase() === "ignore" ? `${lead}insert ignore` : `${lead}replace`,
  );
}

function rewritePartialIndex(sql: string) {
  const masked = maskStringsAndComments(sql);
  const leading = stripLeadingTrivia(masked);
  const whereClause = /\s+where\b[\s\S]*$/i.exec(masked);
  if (!whereClause || whereClause.index === undefined) return sql;
  if (/^\s*create\s+unique\s+index\b/i.test(leading)) {
    throw new Error("SQLite partial unique index cannot be translated to MySQL");
  }
  if (!/^\s*create\s+index\b/i.test(leading)) return sql;
  return sql.slice(0, whereClause.index).trimEnd();
}

function rewriteOnConflict(sql: string) {
  const masked = maskStringsAndComments(sql);
  const doNothing = /\s+on\s+conflict(?:\s*\([^)]+\))?\s+do\s+nothing\s*$/i.exec(masked);
  if (doNothing && doNothing.index !== undefined) {
    return sql
      .slice(0, doNothing.index)
      .replace(/^(\s*)insert\s+into\b/i, "$1insert ignore into");
  }
  const doUpdate = /\bon\s+conflict\s*\([^)]+\)\s+do\s+update\s+set\s+/i.exec(masked);
  if (doUpdate && doUpdate.index !== undefined) {
    const prefix = sql.slice(0, doUpdate.index);
    const assignments = sql.slice(doUpdate.index + doUpdate[0].length);
    return `${prefix}on duplicate key update ${rewriteExcludedReferences(assignments)}`;
  }
  return sql;
}

function rewriteExcludedReferences(sql: string) {
  let output = "";
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    const match = /^excluded\.([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(sql.slice(index));
    if (match && (index === 0 || !isIdentifierPart(sql[index - 1] ?? ""))) {
      output += `values(${match[1]})`;
      index += match[0].length;
      continue;
    }
    output += sql[index] ?? "";
    index += 1;
  }
  return output;
}

function rewriteSqliteMaster(sql: string) {
  if (!/\bsqlite_master\b/i.test(maskStringsAndComments(sql))) return sql;
  const compact = stripLeadingTrivia(sql).replace(/\s+/g, " ").trim();
  const names =
    /^select\s+name\s+from\s+sqlite_master\s+where\s+type\s*=\s*'table'\s+and\s+name\s+not\s+like\s+'sqlite_%'(?:\s+order\s+by\s+name)?$/i.exec(
      compact,
    );
  if (names) {
    const order = /\border\s+by\s+name$/i.test(compact) ? " order by table_name" : "";
    return `select table_name as name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE'${order}`;
  }
  const exists =
    /^select\s+1\s+from\s+sqlite_master\s+where\s+type\s*=\s*'table'\s+and\s+name\s*=\s*(\?|'(?:''|[^'])*')$/i.exec(
      compact,
    );
  if (exists?.[1]) {
    return `select 1 from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' and table_name = ${exists[1]}`;
  }
  const catalog = /\bfrom\s+sqlite_master(?:\s+(t))?\s+where\s+(?:t\.)?type\s*=/ig;
  const masked = maskStringsAndComments(sql);
  const view = "(select table_name as name, 'table' as type from information_schema.tables where table_schema=database() and table_type='BASE TABLE')";
  let result = "", start = 0;
  for (const match of masked.matchAll(catalog)) {
    const alias = match[1] || "sitenera_catalog";
    result += sql.slice(start, match.index) + "from " + view + " " + alias + " where " + alias + ".type =";
    start = match.index + match[0].length;
  }
  return result + sql.slice(start);
}

const recursiveStringAggregate = /^select\s+group_concat\(json_extract\(node\.value,\s*'\$\.([a-zA-Z_]\w*)'\),\s*('(?:''|[^'])*')\)\s+from\s+json_tree\(((?:\w+\.)?"(?:[^"]|"")+")\)\s+node\s+where\s+node\.type='object'\s+and\s+json_type\(node\.value,\s*'\$\.\1'\)='text'/i;

function rewriteSqliteCalls(sql: string): string {
  let output = "";
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    if (isIdentifierStart(sql[index] ?? "")) {
      const word = readIdentifier(sql, index);
      const open = skipWhitespace(sql, word.next);
      const lower = word.text.toLowerCase();
      if (lower === "select") {
        const members = /^select\s+value\s+from\s+json_each\s*\(/i.exec(sql.slice(index));
        if (members) {
          output += "select value collate utf8mb4_bin from ";
          index += members[0].search(/json_each/i);
          continue;
        }
        const tree = recursiveStringAggregate.exec(sql.slice(index));
        if (tree) {
          const [, member, separator, document] = tree;
          output += `select group_concat(json_unquote(node.value) order by node.position separator ${separator}) from json_table(${document}, '$**.${member}' columns (position for ordinality, value json path '$')) node where json_type(node.value)='STRING'`;
          index += tree[0].length;
          continue;
        }
      }
      const known = ["cast", "json", "json_extract", "json_type", "json_each", "length", "datetime", "changes", "char"].includes(lower);
      if (sql[open] === "(" && known) {
        const call = parseArguments(sql, open);
        const args = call.args.map((arg) => rewriteSqliteCalls(arg));
        if (lower === "json" && args.length === 1) {
          output += `cast(cast(${args[0]} as json) as char character set utf8mb4)`;
          index = call.next;
          continue;
        }
        if (lower === "json_extract" && args.length === 2) {
          const rendered = renderJsonExtract(args[0] ?? "", args[1] ?? "");
          const used = rewriteJsonExtractUse(sql, call.next, rendered);
          if (used) {
            output += used.sql;
            index = used.next;
            continue;
          }
          output += rendered;
          index = call.next;
          continue;
        }
        if (lower === "cast" && args.length === 1 && /\s+as\s+integer$/i.test(args[0]!)) {
          output += "cast("+args[0]!.replace(/\s+as\s+integer$/i," as signed")+")";
          index = call.next;
          continue;
        }
        if (lower === "char" && args.length === 1 && /^\d+$/.test(args[0]!)) {
          const code = Number(args[0]);
          if (code <= 0x10ffff) {
            const hex = Array.from(new TextEncoder().encode(String.fromCodePoint(code)), byte => byte.toString(16).padStart(2, "0")).join("");
            output += `convert(0x${hex} using utf8mb4)`;
            index = call.next;
            continue;
          }
        }
        if (lower === "json_type" && (args.length === 1 || args.length === 2)) {
          const value = args.length === 1 ? args[0]! : `json_extract(${args.join(", ")})`;
          const bound = value.includes("?");
          const document = bound ? "json_type_input.doc" : value;
          const type = `case json_type(${document}) when 'STRING' then 'text' when 'DOUBLE' then 'real' when 'BOOLEAN' then json_unquote(${document}) else lower(json_type(${document})) end`;
          output += bound ? `(select ${type} from (select ${value} as doc) json_type_input)` : `(${type})`;
          index = call.next;
          continue;
        }
        if (lower === "json_each" && args.length === 1) {
          const alias = peekIdentifier(sql, call.next);
          const named = alias && !clauseWords.has(alias.text.toLowerCase());
          output += `json_table(${args[0]}, '$[*]' columns (value ${named ? "json" : "text"} path '$'))${named ? "" : " as json_each"}`;
          index = call.next;
          continue;
        }
        if (lower === "changes" && args.length === 0) {
          output += "row_count()";
          index = call.next;
          continue;
        }
        if (lower === "length" && args.length === 1) {
          output += `char_length(${args[0]})`;
          index = call.next;
          continue;
        }
        if (lower === "datetime" && args.length === 1 && /^'now'$/i.test((args[0] ?? "").trim())) {
          output += "utc_timestamp()";
          index = call.next;
          continue;
        }
        output += `${word.text}(${args.join(", ")})`;
        index = call.next;
        continue;
      }
      output += word.text;
      index = word.next;
      continue;
    }
    output += sql[index] ?? "";
    index += 1;
  }
  return output;
}

function renderJsonExtract(document: string, path: string) {
  const extracted = `json_extract(${document}, ${path})`;
  return `(case json_type(${extracted})
    when 'BOOLEAN' then if(${extracted} = cast('true' as json), '1', '0')
    when 'NULL' then null
    else json_unquote(${extracted})
  end)`;
}

function rewriteJsonExtractUse(sql: string, index: number, extracted: string) {
  const membership = readMembership(sql, index);
  if (membership && /^select\b/i.test(membership.values[0] ?? "")) return undefined;
  if (membership) {
    const joiner = membership.negated ? " and " : " or ";
    const operator = membership.negated ? "<>" : "=";
    const comparisons = membership.values.map(
      (value) => `(${compareExtracted(extracted, rewriteSqliteCalls(value), operator)})`,
    );
    return { sql: `(${comparisons.join(joiner)})`, next: membership.next };
  }
  const comparison = readComparison(sql, index);
  if (!comparison) return undefined;
  return {
    sql: compareExtracted(extracted, rewriteSqliteCalls(comparison.operand), comparison.operator),
    next: comparison.next,
  };
}

function compareExtracted(extracted: string, operand: string, operator: string) {
  return `(select case
    when extracted regexp '^-?[0-9]+(\\\\.[0-9]+)?$' and expected regexp '^-?[0-9]+(\\\\.[0-9]+)?$'
      then extracted + 0 ${operator} expected + 0
    else extracted ${operator} expected
  end
  from (select ${extracted} as extracted, (${operand}) as expected) as sqlite_json_cmp)`;
}

function rewriteConcatenations(sql: string): string {
  let output = "";
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    if (sql.startsWith("||", index)) {
      const left = splitLeftOperand(output);
      if (!left.operand) throw new Error("SQLite concatenation is missing its left operand");
      const rights: string[] = [];
      while (sql.startsWith("||", index)) {
        const right = readConcatOperand(sql, index + 2);
        if (!right.text) throw new Error("SQLite concatenation is missing its right operand");
        rights.push(right.text);
        index = right.next;
        const next = skipTrivia(sql, index);
        if (!sql.startsWith("||", next)) break;
        index = next;
      }
      const args = [left.operand, ...rights].map((part) =>
        part === "?" ? "convert(? using utf8mb4) collate utf8mb4_bin" : rewriteConcatenations(part),
      );
      output = `${left.prefix}concat(${args.join(", ")})`;
      continue;
    }
    output += sql[index] ?? "";
    index += 1;
  }
  return output;
}

function splitLeftOperand(output: string) {
  let depth = 0;
  let caseDepth = 0;
  let index = output.length - 1;
  let boundary = -1;
  while (index >= 0) {
    const quote = output[index];
    if (quote === "'" || quote === '"') {
      index = skipQuotedBackward(output, index, quote);
      continue;
    }
    if (output[index] === ")") {
      depth += 1;
      index -= 1;
      continue;
    }
    if (output[index] === "(") {
      if (depth === 0) {
        boundary = index;
        break;
      }
      depth -= 1;
      index -= 1;
      continue;
    }
    if (depth === 0 && ",;=<>!".includes(output[index] ?? "")) {
      boundary = index;
      break;
    }
    if (depth === 0 && isIdentifierPart(output[index] ?? "")) {
      const word = readIdentifierBackward(output, index);
      if (!word) {
        index -= 1;
        continue;
      }
      const lower = word.text.toLowerCase();
      if (lower === "end") {
        caseDepth += 1;
        index = word.start - 1;
        continue;
      }
      if (lower === "case" && caseDepth > 0) {
        caseDepth -= 1;
        index = word.start - 1;
        continue;
      }
      const caseClause = lower === "when" || lower === "then" || lower === "else";
      if (caseDepth > 0 && caseClause) {
        index = word.start - 1;
        continue;
      }
      if (caseClause || stopWords.has(lower)) {
        boundary = word.start + word.text.length - 1;
        break;
      }
      index = word.start - 1;
      continue;
    }
    index -= 1;
  }
  const after = boundary + 1;
  const rest = output.slice(after);
  const leading = /^\s*/.exec(rest)?.[0] ?? "";
  return {
    prefix: output.slice(0, after + leading.length),
    operand: rest.slice(leading.length).trim(),
  };
}

function readConcatOperand(sql: string, index: number) {
  const start = skipTrivia(sql, index);
  let cursor = start;
  let depth = 0;
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped > cursor) {
      cursor = skipped;
      continue;
    }
    if (depth === 0 && sql.startsWith("||", cursor)) break;
    if (sql[cursor] === "(") {
      depth += 1;
      cursor += 1;
      continue;
    }
    if (sql[cursor] === ")") {
      if (depth === 0) break;
      depth -= 1;
      cursor += 1;
      continue;
    }
    if (depth === 0 && ",;".includes(sql[cursor] ?? "")) break;
    if (depth === 0 && "=<>!".includes(sql[cursor] ?? "")) break;
    if (depth === 0 && isIdentifierStart(sql[cursor] ?? "")) {
      const word = readIdentifier(sql, cursor);
      const lower = word.text.toLowerCase();
      if (
        cursor !== start &&
        (stopWords.has(lower) || lower === "when" || lower === "then" || lower === "else" || lower === "end")
      ) {
        break;
      }
      cursor = word.next;
      continue;
    }
    cursor += 1;
  }
  const raw = sql.slice(start, cursor);
  const text = raw.trim();
  const leading = raw.length - raw.trimStart().length;
  return { text, next: start + leading + text.length };
}

function rejectRowid(sql: string) {
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      index = skipped;
      continue;
    }
    if (isIdentifierStart(sql[index] ?? "")) {
      const word = readIdentifier(sql, index);
      if (word.text.toLowerCase() === "rowid") {
        throw new Error("SQLite rowid cannot be translated to MySQL");
      }
      index = word.next;
      continue;
    }
    index += 1;
  }
}

function readMembership(sql: string, index: number) {
  const first = peekIdentifier(sql, index);
  if (!first) return undefined;
  let negated = false;
  let cursor = first.next;
  if (first.text.toLowerCase() === "not") {
    const second = peekIdentifier(sql, first.next);
    if (second?.text.toLowerCase() !== "in") return undefined;
    negated = true;
    cursor = second.next;
  } else if (first.text.toLowerCase() !== "in") return undefined;
  const open = skipWhitespace(sql, cursor);
  if (sql[open] !== "(") return undefined;
  const list = parseArguments(sql, open);
  return { negated, values: list.args, next: list.next };
}

function readComparison(sql: string, index: number) {
  const start = skipTrivia(sql, index);
  const two = sql.slice(start, start + 2);
  let operator = "";
  let cursor = start;
  if (two === "<=" || two === ">=" || two === "<>" || two === "!=") {
    operator = two === "!=" ? "<>" : two;
    cursor = start + 2;
  } else if (sql[start] === "=" || sql[start] === "<" || sql[start] === ">") {
    operator = sql[start] ?? "";
    cursor = start + 1;
  } else return undefined;
  const operand = readConcatOperand(sql, cursor);
  if (!operand.text) return undefined;
  return { operator, operand: operand.text, next: operand.next };
}

function parseArguments(sql: string, openIndex: number) {
  let depth = 1;
  let cursor = openIndex + 1;
  let argStart = cursor;
  const args: string[] = [];
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped > cursor) {
      cursor = skipped;
      continue;
    }
    if (sql[cursor] === "(") {
      depth += 1;
      cursor += 1;
      continue;
    }
    if (sql[cursor] === ")") {
      depth -= 1;
      if (depth === 0) {
        const raw = sql.slice(argStart, cursor).trim();
        if (raw || args.length) args.push(raw);
        return { args, next: cursor + 1 };
      }
      cursor += 1;
      continue;
    }
    if (sql[cursor] === "," && depth === 1) {
      args.push(sql.slice(argStart, cursor).trim());
      cursor += 1;
      argStart = cursor;
      continue;
    }
    cursor += 1;
  }
  throw new Error("Unclosed SQL function call");
}

function maskStringsAndComments(sql: string) {
  let output = "";
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += " ".repeat(skipped - index);
      index = skipped;
      continue;
    }
    output += sql[index] ?? "";
    index += 1;
  }
  return output;
}

function stripLeadingTrivia(sql: string) {
  return sql.slice(skipTrivia(sql, 0));
}

function skipTrivia(sql: string, index: number) {
  let cursor = index;
  while (cursor < sql.length) {
    if (sql.startsWith("--", cursor) || sql.startsWith("/*", cursor)) {
      const skipped = skipLiteral(sql, cursor);
      if (skipped === cursor) break;
      cursor = skipped;
      continue;
    }
    if (!/\s/.test(sql[cursor] ?? "")) break;
    cursor += 1;
  }
  return cursor;
}

function skipLiteral(sql: string, index: number) {
  if (sql.startsWith("--", index)) {
    const end = sql.indexOf("\n", index);
    return end === -1 ? sql.length : end;
  }
  if (sql.startsWith("/*", index)) {
    const end = sql.indexOf("*/", index + 2);
    return end === -1 ? sql.length : end + 2;
  }
  const quote = sql[index];
  if (quote === "'" || quote === '"') return readQuoted(sql, index, quote).next;
  return index;
}

function readQuoted(sql: string, index: number, quote: "'" | '"') {
  let cursor = index + 1;
  while (cursor < sql.length) {
    if (sql[cursor] === quote) {
      if (sql[cursor + 1] === quote) {
        cursor += 2;
        continue;
      }
      return { text: sql.slice(index, cursor + 1), next: cursor + 1 };
    }
    cursor += 1;
  }
  return { text: sql.slice(index), next: sql.length };
}

function skipQuotedBackward(sql: string, index: number, quote: string) {
  let cursor = index - 1;
  while (cursor >= 0) {
    if (sql[cursor] === quote) {
      if (sql[cursor - 1] === quote) {
        cursor -= 2;
        continue;
      }
      return cursor - 1;
    }
    cursor -= 1;
  }
  return -1;
}

function peekIdentifier(sql: string, index: number) {
  const start = skipTrivia(sql, index);
  if (!isIdentifierStart(sql[start] ?? "")) return undefined;
  const word = readIdentifier(sql, start);
  return { text: word.text, next: word.next };
}

function readIdentifier(sql: string, index: number) {
  let cursor = index + 1;
  while (cursor < sql.length && isIdentifierPart(sql[cursor] ?? "")) cursor += 1;
  return { text: sql.slice(index, cursor), next: cursor };
}

function readIdentifierBackward(sql: string, index: number) {
  let cursor = index;
  while (cursor >= 0 && isIdentifierPart(sql[cursor] ?? "")) cursor -= 1;
  const start = cursor + 1;
  if (!isIdentifierStart(sql[start] ?? "")) return undefined;
  return { text: sql.slice(start, index + 1), start };
}

function skipWhitespace(sql: string, index: number) {
  let cursor = index;
  while (cursor < sql.length && /\s/.test(sql[cursor] ?? "")) cursor += 1;
  return cursor;
}

function isIdentifierStart(value: string) {
  return /[A-Za-z_]/.test(value);
}

function isIdentifierPart(value: string) {
  return /[A-Za-z0-9_]/.test(value);
}
