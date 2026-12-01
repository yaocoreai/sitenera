const numericTextPattern = "'^-?[0-9]+(\\.[0-9]+)?$'";

export const postgresSubsetSupportStatements = [
  `create or replace function pg_temp.sqlite_json_valid(doc text) returns boolean language plpgsql immutable as $body$
   begin perform doc::jsonb; return doc is not null; exception when invalid_text_representation then return false; end
   $body$`,
  `create or replace function pg_temp.sqlite_guard_error(doc text) returns integer language plpgsql volatile as $body$
   begin raise exception 'invalid JSON guard' using errcode='22P02'; end
   $body$`,
  `create or replace function pg_temp.sqlite_substr(value text, start integer)
returns text
language sql
immutable
as $sqlite_subset$
  select case
    when value is null or start is null then null
    when start > 0 then substr(value, start)
    when start < 0 then substr(value, greatest(length(value) + start + 1, 1))
    else substr(value, 1)
  end
$sqlite_subset$`,
  `create or replace function pg_temp.sqlite_json_cmp(extracted text, expected text, operator text)
returns boolean
language sql
immutable
as $sqlite_subset$
  select case
    when extracted is null or expected is null then null
    when extracted ~ ${numericTextPattern} and expected ~ ${numericTextPattern} then
      case operator
        when '=' then extracted::numeric = expected::numeric
        when '<>' then extracted::numeric <> expected::numeric
        when '>' then extracted::numeric > expected::numeric
        when '>=' then extracted::numeric >= expected::numeric
        when '<' then extracted::numeric < expected::numeric
        when '<=' then extracted::numeric <= expected::numeric
        else null
      end
    else
      case operator
        when '=' then extracted = expected
        when '<>' then extracted <> expected
        when '>' then extracted > expected
        when '>=' then extracted >= expected
        when '<' then extracted < expected
        when '<=' then extracted <= expected
        else null
      end
  end
$sqlite_subset$`,
];

export function translateSqliteSubsetSqlForPostgres(sql: string): string {
  const statements = translateSqliteStatement(sql);
  if (statements.length !== 1) throw new Error('SQLite subset statement expanded into multiple Postgres statements');
  return statements[0] ?? '';
}

export function translateSqliteScript(sql: string): string[] {
  return splitSqlScript(sql).flatMap((statement) => translateSqliteStatement(statement));
}

export function splitSqlScript(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let index = 0;
  const blocks: Array<'begin' | 'case'> = [];
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      index = skipped;
      continue;
    }
    if (sql[index] === ';') {
      if (!blocks.length) {
        const statement = sql.slice(start, index).trim();
        if (statement) statements.push(statement);
        start = index + 1;
      }
      index += 1;
      continue;
    }
    if (isIdentifierStart(sql[index] ?? '')) {
      const word = readIdentifier(sql, index);
      const keyword = word.text.toLowerCase();
      if (keyword === 'begin') {
        const after = skipWhitespace(sql, word.next);
        if (sql[after] !== ';') blocks.push('begin');
      } else if (keyword === 'case') blocks.push('case');
      else if (keyword === 'end' && blocks.length) blocks.pop();
      index = word.next;
      continue;
    }
    index += 1;
  }
  const tail = sql.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function translateSqliteStatement(sql: string): string[] {
  const trigger = translateCreateTrigger(sql);
  if (trigger) return trigger;
  let next = rewriteSqliteMaster(sql);
  if (/\bsqlite_master\b/i.test(maskStringsAndComments(next))) {
    throw new Error('SQLite catalog query cannot be translated to Postgres');
  }
  if (/^\s*pragma\b/i.test(stripLeadingTrivia(next))) throw new Error('SQLite PRAGMA cannot be translated to Postgres');
  next = rewriteSqliteCalls(next);
  const tableStart = /^\s*create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"[^"]+"|\w+)\s*\(/i.exec(next);
  if (tableStart) {
    const start = tableStart[0].length;
    const list = parseArguments(next,start-1);
    const columns = list.args.map(col => col.replace(/^((?:"[^"]+"|[a-z_]\w*)\s+)(blob|real)\b/i,
      (_,prefix,kind) => prefix + (kind.toLowerCase() === "blob" ? "bytea" : "double precision")));
    next = next.slice(0,start) + columns.join(", ") + next.slice(list.next-1);
  }
  next = translateSqliteTokens(next);
  const indexStart = /^\s*create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?(?:"[^"]+"|\w+)\s+on\s+(?:"[^"]+"|\w+)\s*\(/i.exec(next);
  if (indexStart) {
    const start = indexStart[0].length;
    const end = parseArguments(next,start-1).next-1;
    next = next.slice(0,start)+rewriteOrderList(next.slice(start,end))+next.slice(end);
  }
  next = rewriteOrderByNulls(next);
  next = rewriteBinaryCollation(next);
  return [next];
}

function rewriteBinaryCollation(sql: string) {
  let output = '';
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    if (isIdentifierStart(sql[index] ?? '')) {
      const word = readIdentifier(sql, index);
      const next = peekIdentifier(sql, word.next);
      if (word.text.toLowerCase() === 'collate' && next?.text.toLowerCase() === 'binary') {
        output += 'collate "C"';
        index = next.next;
        continue;
      }
      output += word.text;
      index = word.next;
      continue;
    }
    output += sql[index] ?? '';
    index += 1;
  }
  return output;
}

function translateCreateTrigger(sql: string): string[] | undefined {
  const source = stripLeadingTrivia(sql).trim();
  const prefix = /^create\s+trigger\s+([A-Za-z_][A-Za-z0-9_]*)\s+/i.exec(source);
  if (!prefix?.[1]) return undefined;
  if (/\bfor\s+each\s+row\b/i.test(source) || /\bexecute\s+(?:function|procedure)\b/i.test(source)) return undefined;
  let index = prefix[0].length;
  const name = prefix[1];
  const timing = readTriggerTiming(source, index);
  index = timing.next;
  const event = readIdentifierAt(source, index);
  const eventName = event.text.toLowerCase();
  if (!['insert', 'delete', 'update'].includes(eventName)) {
    throw new Error(`SQLite trigger event cannot be translated: ${name}`);
  }
  index = event.next;
  let ofClause = '';
  const ofWord = peekIdentifier(source, index);
  if (eventName === 'update' && ofWord?.text.toLowerCase() === 'of') {
    index = ofWord.next;
    const columns: string[] = [];
    while (index < source.length) {
      const column = readIdentifierAt(source, index);
      columns.push(column.text);
      index = column.next;
      const separator = peekIdentifier(source, index);
      if (sqlChar(source, index) === ',') {
        index = skipWhitespace(source, index + 1);
        continue;
      }
      if (separator?.text.toLowerCase() === 'on') break;
      throw new Error(`SQLite trigger column list cannot be translated: ${name}`);
    }
    ofClause = ` of ${columns.join(', ')}`;
  }
  const onWord = readIdentifierAt(source, index);
  if (onWord.text.toLowerCase() !== 'on') throw new Error(`SQLite trigger is missing ON: ${name}`);
  const table = readIdentifierAt(source, onWord.next);
  index = table.next;
  const header = readUntilKeyword(source, index, 'begin');
  const whenText = header.text.replace(/^when\s+/i, '').trim();
  const when = header.text ? whenText : '';
  if (header.text && !/^when\b/i.test(header.text)) throw new Error(`SQLite trigger clause cannot be translated: ${name}`);
  const body = readTriggerBody(source, header.next);
  if (body.next < stripTrailingTrivia(source).length) {
    throw new Error(`SQLite trigger has trailing SQL: ${name}`);
  }
  const action = translateTriggerBody(body.text, when ? rewriteSqliteCalls(when) : '');
  if (action.includes('$sqlite_trigger$')) throw new Error(`SQLite trigger message cannot be quoted: ${name}`);
  const returnRow = eventName === 'delete' ? 'old' : 'new';
  const functionName = triggerFunctionName(name);
  return [
    `create or replace function ${functionName}() returns trigger language plpgsql as $sqlite_trigger$
begin
${action}
return ${returnRow};
end;
$sqlite_trigger$`,
    `drop trigger if exists ${name} on ${table.text}`,
    `create trigger ${name} ${timing.text}${eventName}${ofClause} on ${table.text} for each row execute function ${functionName}()`,
  ];
}

function translateTriggerBody(body: string, when: string): string {
  const statements = splitSqlScript(body.endsWith(';') ? body : `${body};`);
  if (!statements.length) throw new Error('SQLite trigger body is empty');
  const lines = statements.map((statement) => translateTriggerAction(statement));
  if (!when) return lines.join('\n');
  return `if ${when} then\n${lines.join('\n')}\nend if;`;
}

function translateTriggerAction(statement: string): string {
  const compact = statement.trim().replace(/;\s*$/, '');
  const raise = /^select\s+raise\s*\(\s*abort\s*,\s*'((?:''|[^'])*)'\s*\)\s*$/i.exec(compact);
  if (raise?.[1] !== undefined) return `raise exception '${raise[1]}';`;
  const casePrefix = /^select\s+case\s+when\s+/i.exec(compact);
  if (casePrefix) {
    const thenAt = findKeyword(compact, casePrefix[0].length, 'then');
    if (thenAt < 0) throw new Error('SQLite trigger CASE is missing THEN');
    const condition = rewriteSqliteCalls(compact.slice(casePrefix[0].length, thenAt).trim());
    const rest = compact.slice(thenAt).replace(/^then\s+/i, '');
    const inner = /^raise\s*\(\s*abort\s*,\s*'((?:''|[^'])*)'\s*\)\s*end\s*$/i.exec(rest);
    if (inner?.[1] === undefined) throw new Error('SQLite trigger CASE must RAISE and END');
    return `if ${condition} then\nraise exception '${inner[1]}';\nend if;`;
  }
  throw new Error(`SQLite trigger statement cannot be translated: ${compact.slice(0, 180)}`);
}

function triggerFunctionName(name: string) {
  const suffix = '_fn';
  const base = name.length + suffix.length <= 63 ? name : name.slice(0, 63 - suffix.length);
  return `${base}${suffix}`;
}

function readTriggerTiming(sql: string, index: number) {
  const first = readIdentifierAt(sql, index);
  if (first.text.toLowerCase() === 'instead') {
    const second = readIdentifierAt(sql, first.next);
    if (second.text.toLowerCase() !== 'of') throw new Error('SQLite trigger timing cannot be translated');
    return { text: 'instead of ', next: second.next };
  }
  const timing = first.text.toLowerCase();
  if (timing !== 'before' && timing !== 'after') throw new Error(`SQLite trigger timing cannot be translated: ${first.text}`);
  return { text: `${timing} `, next: first.next };
}

function readTriggerBody(sql: string, index: number) {
  let depth = 1;
  let cursor = index;
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped > cursor) {
      cursor = skipped;
      continue;
    }
    if (isIdentifierStart(sql[cursor] ?? '')) {
      const word = readIdentifier(sql, cursor);
      const keyword = word.text.toLowerCase();
      if (keyword === 'begin' || keyword === 'case') depth += 1;
      if (keyword === 'end') {
        depth -= 1;
        if (depth === 0) return { text: sql.slice(index, cursor).trim(), next: word.next };
      }
      cursor = word.next;
      continue;
    }
    cursor += 1;
  }
  throw new Error('SQLite trigger body is missing END');
}

function readUntilKeyword(sql: string, index: number, keyword: string) {
  let depth = 0;
  let cursor = index;
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped > cursor) {
      cursor = skipped;
      continue;
    }
    if (sql[cursor] === '(') depth += 1;
    if (sql[cursor] === ')') depth -= 1;
    if (depth === 0 && isIdentifierStart(sql[cursor] ?? '')) {
      const word = readIdentifier(sql, cursor);
      if (word.text.toLowerCase() === keyword) return { text: sql.slice(index, cursor).trim(), next: word.next };
      cursor = word.next;
      continue;
    }
    cursor += 1;
  }
  throw new Error(`SQL is missing ${keyword.toUpperCase()}`);
}

function findKeyword(sql: string, index: number, keyword: string) {
  let depth = 0;
  let cursor = index;
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped > cursor) {
      cursor = skipped;
      continue;
    }
    if (sql[cursor] === '(') depth += 1;
    if (sql[cursor] === ')') depth -= 1;
    if (depth === 0 && isIdentifierStart(sql[cursor] ?? '')) {
      const word = readIdentifier(sql, cursor);
      if (word.text.toLowerCase() === keyword) return cursor;
      cursor = word.next;
      continue;
    }
    cursor += 1;
  }
  return -1;
}

function rewriteSqliteMaster(sql: string): string {
  if (!/\bsqlite_master\b/i.test(maskStringsAndComments(sql))) return sql;
  const compact = stripLeadingTrivia(sql).replace(/\s+/g, ' ').trim();
  const names = /^select\s+name\s+from\s+sqlite_master\s+where\s+type\s*=\s*'table'\s+and\s+name\s+not\s+like\s+'sqlite_%'(?:\s+and\s+name\s+not\s+like\s+'_cf_%')?(?:\s+order\s+by\s+name)?$/i.exec(compact);
  if (names) {
    const order = /\border\s+by\s+name$/i.test(compact) ? ' order by table_name' : '';
    return `select table_name as name from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE'${order}`;
  }
  const exists = /^select\s+1\s+from\s+sqlite_master\s+where\s+type\s*=\s*'table'\s+and\s+name\s*=\s*(\?|'(?:''|[^'])*')$/i.exec(compact);
  if (exists?.[1]) {
    return `select 1 from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE' and table_name = ${exists[1]}`;
  }
  const catalog = /\bfrom\s+sqlite_master(?:\s+(t))?\s+where\s+(?:t\.)?type\s*=/ig;
  const masked = maskStringsAndComments(sql);
  const view = "(select table_name as name, 'table' as type from information_schema.tables where table_schema=current_schema() and table_type='BASE TABLE')";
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
  let output = '';
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    if (isIdentifierStart(sql[index] ?? '')) {
      const word = readIdentifier(sql, index);
      if (word.text.toLowerCase() === 'select') {
        const aggregate = recursiveStringAggregate.exec(sql.slice(index));
        if (aggregate) {
          const [, member, separator, document] = aggregate;
          output += `select string_agg(node.value #>> '{}', ${separator} order by node.position) from jsonb_path_query((${document})::jsonb, 'strict $.** ? (@.type() == "object" && exists (@.${member})).${member} ? (@.type() == "string")') with ordinality as node(value, position)`;
          index += aggregate[0].length;
          continue;
        }
      }
      const open = skipWhitespace(sql, word.next);
      if (sql[open] === '(') {
        const call = parseArguments(sql, open);
        const args = call.args.map((arg) => rewriteSqliteCalls(arg));
        const rendered = renderCall(word.text, args);
        if (word.text.toLowerCase() === 'json_extract' && args.length === 2) {
          const used = rewriteJsonExtractUse(sql, call.next, rendered);
          if (used) {
            output += used.sql;
            index = used.next;
            continue;
          }
        }
        output += rendered;
        index = call.next;
        continue;
      }
      output += word.text;
      index = word.next;
      continue;
    }
    output += sql[index] ?? '';
    index += 1;
  }
  return output;
}

function renderCall(name: string, args: string[]) {
  const lower = name.toLowerCase();
  if (lower === 'char' && args.length) return args.map(arg => `chr((${arg})::integer)`).join(" || ");
  if (lower === 'ifnull' && args.length === 2) return `coalesce(${args.join(', ')})`;
  if (lower === 'json_valid' && args.length === 1) return `pg_temp.sqlite_json_valid((${args[0]})::text)`;
  if (lower === 'json_type' && args.length === 2) {
    const path = postgresJsonPath(args[1]!);
    return renderCall('json_type', [`jsonb_path_query_first((${args[0]})::jsonb, ${path})`]);
  }
  if (lower === 'json_type' && args.length === 1) return `(select case jsonb_typeof(v) when 'string' then 'text' when 'number' then case when v::text ~ '^-?[0-9]+$' then 'integer' else 'real' end when 'boolean' then v::text else jsonb_typeof(v) end from (select (${args[0]})::jsonb v) jt)`;
  if (lower === 'json_extract' && args[1] === "'$'" && args[0]?.startsWith("'")) {
    const doc = args[0];
    if (/^'(?:invalid|entry layout changed)'\s*\|\|/.test(doc)) return `pg_temp.sqlite_guard_error(${doc})`;
    const text = readSqlString(doc.trim());
    if (text) {
      try { JSON.parse(text.value); } catch { return `pg_temp.sqlite_guard_error(${doc})`; }
    }
  }
  if (lower === 'json_extract' && args.length === 2) return renderJsonExtract(args[0] ?? '', args[1] ?? '');
  if (lower === 'json_each' && args.length === 1) return `jsonb_array_elements_text((${args[0]})::jsonb)`;
  if (lower === 'substr' && args.length === 2 && (args[1] ?? '').trim().startsWith('-')) return `pg_temp.sqlite_substr(${args[0]}, ${args[1]!.trim() === '-?' ? '-(?::integer)' : args[1]})`;
  if (lower === 'changes' && args.length === 0) return "(current_setting('sqlite.changes', true)::integer)";
  return `${name}(${args.join(', ')})`;
}

function renderJsonExtract(document: string, path: string) {
  const jsonPath = sqlStringLiteral(path) ? postgresJsonPath(path) : `(${path})::jsonpath`;
  return `(select case
    when jsonb_typeof(extracted.item) = 'boolean' then case when extracted.item = 'true'::jsonb then '1' else '0' end
    when jsonb_typeof(extracted.item) = 'null' then null
    else extracted.item #>> '{}'
  end
  from (select jsonb_path_query_first((${document})::jsonb, ${jsonPath}) as item) extracted)`;
}

function postgresJsonPath(path: string) {
  const literal = readSqlString(path.trim());
  if (!literal) return `(${path})::jsonpath`;
  if (!literal.value.startsWith('$')) return `'${literal.value.replace(/'/g, "''")}'::jsonpath`;
  let index = 1;
  let output = '$';
  while (index < literal.value.length) {
    if (literal.value[index] === '.') {
      index += 1;
      const start = index;
      while (index < literal.value.length && literal.value[index] !== '.' && literal.value[index] !== '[') index += 1;
      const key = literal.value.slice(start, index);
      output += /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `.${key}` : `."${key.replace(/"/g, '\\"')}"`;
      continue;
    }
    if (literal.value[index] === '[') {
      const end = literal.value.indexOf(']', index);
      if (end < 0) break;
      output += literal.value.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    break;
  }
  return `'${output.replace(/'/g, "''")}'::jsonpath`;
}

function rewriteJsonExtractUse(sql: string, index: number, extracted: string) {
  const direction = readDirection(sql, index);
  if (direction) {
    const nulls = direction.text === 'desc' ? 'nulls last' : 'nulls first';
    if (containsPlaceholder(extracted)) return { sql: `${extracted} ${direction.text} ${nulls}`, next: direction.next };
    return {
      sql: `(case when (${extracted}) ~ ${numericTextPattern} then (${extracted})::numeric else null end) ${direction.text} ${nulls}, (${extracted}) ${direction.text} ${nulls}`,
      next: direction.next,
    };
  }
  const membership = readMembership(sql, index);
  if (membership) {
    const joiner = membership.negated ? ' and ' : ' or ';
    const operator = membership.negated ? '<>' : '=';
    const comparisons = membership.values.map((value) => `pg_temp.sqlite_json_cmp(${extracted}, (${rewriteSqliteCalls(value)})::text, '${operator}')`);
    return { sql: `(${comparisons.join(joiner)})`, next: membership.next };
  }
  const comparison = readComparison(sql, index);
  if (!comparison) return undefined;
  return {
    sql: `pg_temp.sqlite_json_cmp(${extracted}, (${rewriteSqliteCalls(comparison.operand)})::text, '${comparison.operator}')`,
    next: comparison.next,
  };
}

function readDirection(sql: string, index: number) {
  const word = peekIdentifier(sql, index);
  const text = word?.text.toLowerCase();
  if (!word || (text !== 'asc' && text !== 'desc')) return undefined;
  return { text, next: word.next };
}

function readMembership(sql: string, index: number) {
  const first = peekIdentifier(sql, index);
  if (!first) return undefined;
  let negated = false;
  let cursor = first.next;
  if (first.text.toLowerCase() === 'not') {
    const second = peekIdentifier(sql, first.next);
    if (second?.text.toLowerCase() !== 'in') return undefined;
    negated = true;
    cursor = second.next;
  } else if (first.text.toLowerCase() !== 'in') return undefined;
  const open = skipWhitespace(sql, cursor);
  if (sql[open] !== '(') return undefined;
  const list = parseArguments(sql, open);
  return { negated, values: list.args, next: list.next };
}

function readComparison(sql: string, index: number) {
  const start = skipTrivia(sql, index);
  const two = sql.slice(start, start + 2);
  let operator = '';
  let cursor = start;
  if (two === '<=' || two === '>=' || two === '<>' || two === '!=') {
    operator = two === '!=' ? '<>' : two;
    cursor = start + 2;
  } else if (sql[start] === '=' || sql[start] === '<' || sql[start] === '>') {
    operator = sql[start] ?? '';
    cursor = start + 1;
  } else return undefined;
  const operand = readOperand(sql, cursor);
  if (!operand.text) return undefined;
  return { operator, operand: operand.text, next: operand.next };
}

function readOperand(sql: string, index: number) {
  const start = skipTrivia(sql, index);
  let cursor = start;
  let depth = 0;
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped > cursor) {
      cursor = skipped;
      continue;
    }
    if (sql[cursor] === '(') {
      depth += 1;
      cursor += 1;
      continue;
    }
    if (sql[cursor] === ')') {
      if (depth === 0) break;
      depth -= 1;
      cursor += 1;
      continue;
    }
    if (depth === 0 && (sql[cursor] === ',' || sql[cursor] === ';')) break;
    if (depth === 0 && isIdentifierStart(sql[cursor] ?? '')) {
      const word = readIdentifier(sql, cursor);
      if (cursor !== start && ['and', 'or', 'as', 'from', 'join', 'left', 'right', 'inner', 'outer', 'on', 'limit', 'offset', 'group', 'order', 'union', 'where', 'having', 'asc', 'desc'].includes(word.text.toLowerCase())) break;
      cursor = word.next;
      continue;
    }
    cursor += 1;
  }
  return { text: sql.slice(start, cursor).trim(), next: cursor };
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
    if (sql[cursor] === '(') {
      depth += 1;
      cursor += 1;
      continue;
    }
    if (sql[cursor] === ')') {
      depth -= 1;
      if (depth === 0) {
        const raw = sql.slice(argStart, cursor).trim();
        if (raw || args.length) args.push(raw);
        return { args, next: cursor + 1 };
      }
      cursor += 1;
      continue;
    }
    if (sql[cursor] === ',' && depth === 1) {
      args.push(sql.slice(argStart, cursor).trim());
      cursor += 1;
      argStart = cursor;
      continue;
    }
    cursor += 1;
  }
  throw new Error('Unclosed SQL function call');
}

function translateSqliteTokens(sql: string): string {
  let output = '';
  let index = 0;
  let parameter = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    if (sql[index] === '?') {
      parameter += 1;
      output += `$${parameter}`;
      if (/^\s+is\s+(?:not\s+)?null\b/i.test(sql.slice(index+1))) output += '::text';
      index += 1;
      continue;
    }
    if (isIdentifierStart(sql[index] ?? '')) {
      const word = readIdentifier(sql, index);
      const afterWord = skipWhitespace(sql, word.next);
      const lower = word.text.toLowerCase();
      if (lower === 'instr' && sql[afterWord] === '(') output += 'strpos';
      else if (lower === 'rowid') output += 'ctid';
      else output += word.text;
      index = word.next;
      continue;
    }
    output += sql[index] ?? '';
    index += 1;
  }
  return output;
}

function rewriteOrderByNulls(sql: string): string {
  let output = '';
  let index = 0;
  let depth = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += sql.slice(index, skipped);
      index = skipped;
      continue;
    }
    if (sql[index] === '(') depth += 1;
    if (sql[index] === ')') depth = Math.max(0, depth - 1);
    if (isIdentifierStart(sql[index] ?? '')) {
      const word = readIdentifier(sql, index);
      const next = peekIdentifier(sql, word.next);
      if (word.text.toLowerCase() === 'order' && next?.text.toLowerCase() === 'by') {
        const listStart = next.next;
        const listEnd = findOrderByListEnd(sql, listStart, depth);
        output += `${sql.slice(index, listStart)} ${rewriteOrderList(sql.slice(listStart, listEnd)).trim()}`;
        index = listEnd;
        if (sql[index] && !/\s/.test(sql[index])) output += ' ';
        continue;
      }
      output += word.text;
      index = word.next;
      continue;
    }
    output += sql[index] ?? '';
    index += 1;
  }
  return output;
}

function findOrderByListEnd(sql: string, index: number, startDepth: number) {
  let depth = startDepth;
  let cursor = index;
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped > cursor) {
      cursor = skipped;
      continue;
    }
    if (sql[cursor] === '(') depth += 1;
    if (sql[cursor] === ')') {
      if (depth === startDepth) return cursor;
      depth -= 1;
    }
    if (depth === startDepth && isIdentifierStart(sql[cursor] ?? '')) {
      const word = readIdentifier(sql, cursor);
      if (['limit', 'offset', 'fetch', 'union', 'except', 'intersect', 'window', 'returning'].includes(word.text.toLowerCase())) return cursor;
      cursor = word.next;
      continue;
    }
    cursor += 1;
  }
  return sql.length;
}

function rewriteOrderList(list: string) {
  return splitCommaList(list).map((item) => {
    const trimmed = item.trim();
    if (!trimmed || /\bnulls\s+(first|last)\b/i.test(trimmed)) return trimmed;
    const directed = /^(.*?)(?:\s+(asc|desc))\s*$/is.exec(trimmed);
    if (directed?.[1] && directed[2]) {
      const direction = directed[2].toLowerCase();
      return `${directed[1]} ${direction} ${direction === 'desc' ? 'nulls last' : 'nulls first'}`;
    }
    return `${trimmed} asc nulls first`;
  }).join(', ');
}

function splitCommaList(value: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < value.length) {
    const skipped = skipLiteral(value, index);
    if (skipped > index) {
      index = skipped;
      continue;
    }
    if (value[index] === '(') depth += 1;
    if (value[index] === ')') depth -= 1;
    if (value[index] === ',' && depth === 0) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  parts.push(value.slice(start));
  return parts;
}

function containsPlaceholder(sql: string) {
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      index = skipped;
      continue;
    }
    if (sql[index] === '?') return true;
    index += 1;
  }
  return false;
}

function sqlStringLiteral(value: string) {
  return readSqlString(value.trim()) !== undefined;
}

function readSqlString(value: string) {
  if (!value.startsWith("'")) return undefined;
  const quoted = readQuoted(value, 0, "'");
  if (quoted.next !== value.length) return undefined;
  return { value: quoted.text.slice(1, -1).replace(/''/g, "'") };
}

function maskStringsAndComments(sql: string) {
  let output = '';
  let index = 0;
  while (index < sql.length) {
    const skipped = skipLiteral(sql, index);
    if (skipped > index) {
      output += ' '.repeat(skipped - index);
      index = skipped;
      continue;
    }
    output += sql[index] ?? '';
    index += 1;
  }
  return output;
}

function stripLeadingTrivia(sql: string) {
  return sql.slice(skipTrivia(sql, 0));
}

function stripTrailingTrivia(sql: string) {
  return sql.replace(/(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+$/g, '');
}

function skipTrivia(sql: string, index: number) {
  let cursor = index;
  while (cursor < sql.length) {
    const skipped = skipLiteral(sql, cursor);
    if (skipped === cursor) {
      if (!/\s/.test(sql[cursor] ?? '')) break;
      cursor += 1;
      continue;
    }
    cursor = skipped;
  }
  return cursor;
}

function skipLiteral(sql: string, index: number) {
  if (sql.startsWith('--', index)) {
    const end = sql.indexOf('\n', index);
    return end === -1 ? sql.length : end;
  }
  if (sql.startsWith('/*', index)) {
    const end = sql.indexOf('*/', index + 2);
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

function peekIdentifier(sql: string, index: number) {
  const start = skipTrivia(sql, index);
  if (!isIdentifierStart(sql[start] ?? '')) return undefined;
  const word = readIdentifier(sql, start);
  return { text: word.text, next: word.next };
}

function readIdentifierAt(sql: string, index: number) {
  const start = skipTrivia(sql, index);
  if (!isIdentifierStart(sql[start] ?? '')) throw new Error('SQL identifier is missing');
  return readIdentifier(sql, start);
}

function readIdentifier(sql: string, index: number) {
  let cursor = index + 1;
  while (cursor < sql.length && isIdentifierPart(sql[cursor] ?? '')) cursor += 1;
  return { text: sql.slice(index, cursor), next: cursor };
}

function skipWhitespace(sql: string, index: number) {
  let cursor = index;
  while (cursor < sql.length && /\s/.test(sql[cursor] ?? '')) cursor += 1;
  return cursor;
}

function sqlChar(sql: string, index: number) {
  return sql[skipWhitespace(sql, index)] ?? '';
}

function isIdentifierStart(value: string) {
  return /[A-Za-z_]/.test(value);
}

function isIdentifierPart(value: string) {
  return /[A-Za-z0-9_]/.test(value);
}
