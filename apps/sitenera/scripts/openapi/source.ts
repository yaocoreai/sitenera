import { parse, type ParserPlugin } from "@babel/parser";
import type { Node } from "@babel/types";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FailureRecord, HeaderRecord, ParameterRecord, RequestHeaderRecord, RequestPart, SuccessKind, SuccessRecord } from "./registry.ts";

const plugins: ParserPlugin[] = ["typescript"];
let activeParsedProperties: ReadonlyMap<string, DetailSchema> | undefined;
let activeLocalSchemas: Map<string, DetailSchema> | undefined;
let activeLocalMethods: Map<string, ReadonlyMap<string, MethodTarget>> | undefined;
let activeLocalFunctions: Map<string, FunctionNode> | undefined;
let activeMapValues: Map<string, DetailSchema> | undefined;
let activeCallbacks: ReadonlyMap<string, DetailSchema> | undefined;
let activeNarrowed: ReadonlySet<string> | undefined;
let activeIncludedKeys: ReadonlyMap<string, ReadonlySet<string>> | undefined;
let activeDiscriminants: ReadonlyMap<string, readonly Discriminant[]> | undefined;
let activeConsts: Set<string> | undefined;
let activeOwner = "";
let activeParameterTypes: ReadonlyMap<string, LocalType> | undefined;
let activeLocalTypes: Map<string, LocalType> | undefined;
const resolvingConstants = new Set<string>();
const inferringValues = new WeakSet<Ast>();
const inferringJsonValues = new WeakSet<Ast>();
const mapReturnValues = new WeakMap<FunctionNode, DetailSchema>();
const importAliases = new WeakMap<ReadonlyMap<string, string>, ReadonlyMap<string, string>>();
const importNamespaces = new WeakMap<ReadonlyMap<string, string>, ReadonlyMap<string, string>>();
const parts = new Set<RequestPart>(["query", "body", "files"]);
const schemaBindingsNeeded = new WeakMap<FunctionNode, boolean>();
const returnGuards = new WeakMap<Ast, {
  narrowedAt: Map<Ast, ReadonlySet<string>>;
  includedAt: Map<Ast, ReadonlyMap<string, ReadonlySet<string>>>;
  discriminantAt: Map<Ast, ReadonlyMap<string, readonly Discriminant[]>>;
}>();

type FunctionNode = Node & { body: Node; params: Node[] };
type Discriminant = { property: string; value: string | number | boolean; exclude?: boolean };
type MethodTarget = {
  fn: FunctionNode;
  functions: ReadonlyMap<string, FunctionNode>;
  constants: ReadonlyMap<string, Ast>;
  imports: ReadonlyMap<string, string>;
  file: string;
  locals?: ReadonlyMap<string, FunctionNode>;
  enclosingMethods?: ReadonlyMap<string, ReadonlyMap<string, MethodTarget>>;
};

export type HandlerFacts = Readonly<{
  handlerFile: string;
  parameters: readonly Omit<ParameterRecord, never>[];
  failures: readonly FailureRecord[];
  successes: readonly SuccessRecord[];
  headers: readonly HeaderRecord[];
  requestHeaders: readonly RequestHeaderRecord[];
}>;

export function readHandler(routeFileUrl: string, handlerName: string, parsedProperties?: ReadonlyMap<string, DetailSchema>, parametersOnly = false): HandlerFacts {
  const routeFile = fileURLToPath(routeFileUrl);
  const handlerFile = resolveImported(routeFile, handlerName) ?? routeFile;
  const { functions, constants, imports } = readModuleFacts(handlerFile);
  const target = functions.get(handlerName);
  const parameters: ParameterRecord[] = [];
  const failures: FailureRecord[] = [];
  const successes: SuccessRecord[] = [];
  const headers: HeaderRecord[] = [];
  const requestHeaders: RequestHeaderRecord[] = [];
  const previousProperties = activeParsedProperties;
  activeParsedProperties = parsedProperties;
  try {
  if (target) {
    collect(target, functions, constants, new Map(), imports, handlerFile, parameters, failures, successes, headers, requestHeaders, new Set(), 0, handlerName, parametersOnly);
  }
  } finally {
    activeParsedProperties = previousProperties;
  }
  return { handlerFile, parameters, failures, successes: uniqueSuccesses(successes), headers: uniqueHeaders(headers), requestHeaders: uniqueRequestHeaders(requestHeaders) };
}

export function inlineValidatorModule(file: string) {
  const source = readFileSync(file, "utf8");
  const tree = parse(source, { sourceType: "module", plugins });
  const statements: string[] = [];
  const needed = new Set<string>();
  for (const node of tree.program.body) {
    if (!isValidatorStatement(node)) continue;
    const statement = source.slice(node.start ?? 0, node.end ?? 0);
    const exported = statement.startsWith("export ") ? statement : `export ${statement}`;
    statements.push(exported);
    for (const name of freeIdentifiers(validatorFunction(node))) needed.add(name);
  }
  if (!statements.length) return undefined;
  needed.delete("defineValidator");
  const locals = new Set<string>();
  const prelude: string[] = [];
  for (const node of tree.program.body) {
    if (node.type !== "VariableDeclaration") continue;
    for (const declarator of node.declarations) {
      if (declarator.id.type !== "Identifier" || !needed.has(declarator.id.name)) continue;
      locals.add(declarator.id.name);
      prelude.push(source.slice(node.start ?? 0, node.end ?? 0));
      for (const name of freeIdentifiers(declarator.init ?? declarator.id)) needed.add(name);
    }
  }
  const imports = [
    `import { defineValidator } from ${JSON.stringify(new URL("./mock-validator.ts", import.meta.url).href)};`,
    ...importLines(tree, file, needed, locals),
  ];
  return [...imports, ...prelude, ...statements].join("\n");
}

type Ast = {
  type?: string;
  name?: string;
  value?: unknown;
  computed?: boolean;
  expression?: Ast;
  object?: Ast;
  property?: Ast;
  test?: Ast;
  consequent?: Ast;
  alternate?: Ast;
  left?: Ast;
  right?: Ast;
  init?: Ast;
  argument?: Ast;
  arguments?: Ast[];
  operator?: string;
  id?: Ast;
  body?: Ast | Ast[];
  block?: Ast;
  kind?: string;
  declarations?: Ast[];
  handler?: Ast;
  finalizer?: Ast;
  typeAnnotation?: Ast;
  elementType?: Ast;
  types?: Ast[];
  literal?: Ast;
  typeName?: Ast;
  members?: Ast[];
  objectType?: Ast;
  indexType?: Ast;
  exprName?: Ast;
  optional?: boolean;
  elements?: Ast[];
  typeParameters?: { params?: Ast[] };
  qualifier?: Ast;
  params?: Ast[];
  parameters?: Ast[];
  shorthand?: boolean;
  generator?: boolean;
  properties?: (Ast & { value?: Ast })[];
  key?: Ast;
  callee?: Ast;
  returnType?: Ast;
  quasis?: { value?: { cooked?: string | null } }[];
  expressions?: Ast[];
};

function nodeBody(node: Ast | undefined) {
  return Array.isArray(node?.body) ? undefined : node?.body;
}

function statementsOf(node: Ast) {
  return Array.isArray(node.body) ? node.body : [];
}

function needsSchemaBindings(fn: FunctionNode): boolean {
  const cached = schemaBindingsNeeded.get(fn);
  if (cached !== undefined) return cached;
  function visit(node: unknown): boolean {
    if (!node || typeof node !== "object" || !("type" in node)) return false;
    const current = node as Ast;
    if (current.type === "CallExpression" && (isCtxCall(current, "json") ||
        (current.callee?.type === "Identifier" && current.arguments?.some(arg => isFunction(unwrap(arg)))))) return true;
    return Object.values(current).some(child => Array.isArray(child) ? child.some(visit) : visit(child));
  }
  const needed = visit(fn.body);
  schemaBindingsNeeded.set(fn, needed);
  return needed;
}

function guardsFor(body: Ast) {
  const cached = returnGuards.get(body);
  if (cached) return cached;
  const narrowedAt = new Map<Ast, ReadonlySet<string>>();
  const includedAt = new Map<Ast, ReadonlyMap<string, ReadonlySet<string>>>();
  const discriminantAt = new Map<Ast, ReadonlyMap<string, readonly Discriminant[]>>();
  narrowedReturns(body, new Set(), narrowedAt);
  guardReturns(body, new Map(), new Map(), includedAt, discriminantAt);
  const guards = { narrowedAt, includedAt, discriminantAt };
  returnGuards.set(body, guards);
  return guards;
}

function collect(
  fn: FunctionNode,
  functions: ReadonlyMap<string, FunctionNode>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  handlerFile: string,
  parameters: ParameterRecord[],
  failures: FailureRecord[],
  successes: SuccessRecord[],
  headers: HeaderRecord[],
  requestHeaders: RequestHeaderRecord[],
  seen: Set<FunctionNode>,
  depth: number,
  owner: string,
  parametersOnly = false,
) {
  if (seen.has(fn) || depth > 6) return;
  seen.add(fn);
  const previousOwner = activeOwner;
  const previousSchemas = activeLocalSchemas;
  const previousMethods = activeLocalMethods;
  const previousFunctions = activeLocalFunctions;
  const previousMapValues = activeMapValues;
  activeOwner = owner;
  activeLocalSchemas = new Map();
  activeLocalMethods = new Map();
  activeLocalFunctions = new Map();
  activeMapValues = new Map();
  const recordedParseCalls = new Set<Ast>();
  const recordedFailNodes = new Set<Ast>();
  const body = fn.body as Ast;
  if (!parametersOnly && body?.type === "BlockStatement") recordStructuredFailures(body, new Map(), constants, bindings, imports, handlerFile, failures, recordedFailNodes);
  const needsBindings = !parametersOnly && needsSchemaBindings(fn);
  const handlerLocals = needsBindings ? parameterTypes(fn, handlerFile) : new Map<string, LocalType>();
  const previousParameterTypes = activeParameterTypes;
  const previousLocalTypes = activeLocalTypes;
  const previousConsts = activeConsts;
  activeParameterTypes = handlerLocals;
  activeLocalTypes = new Map();
  activeConsts = new Set();
  if (needsBindings && body?.type === "BlockStatement") {
    for (const [name, type] of bindingTypes(body, functions, constants, imports, handlerFile, seen)) {
      if (!handlerLocals.has(name)) handlerLocals.set(name, type);
    }
  }
  const guards = needsBindings && body ? guardsFor(body) : undefined;
  const calls: { name: string; args: Ast[] }[] = [];
  const headerBindings = new Map<string, string>();
  const pendingIfs: Ast[] = [];
  const visit = (node: unknown, conditional = false) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "ReturnStatement") {
      const saved = activeNarrowed;
      const savedIncluded = activeIncludedKeys;
      const savedDiscriminants = activeDiscriminants;
      activeNarrowed = guards?.narrowedAt.get(current);
      activeIncludedKeys = guards?.includedAt.get(current);
      activeDiscriminants = guards?.discriminantAt.get(current);
      for (const value of Object.values(current)) {
        if (Array.isArray(value)) value.forEach((item) => visit(item, conditional));
        else visit(value, conditional);
      }
      activeNarrowed = saved;
      activeIncludedKeys = savedIncluded;
      activeDiscriminants = savedDiscriminants;
      return;
    }
    if (current.type === "VariableDeclarator" && current.id?.type === "ObjectPattern") {
      const parsed = parseCall(current.init);
      const parameter = parsed ? parameterFrom(parsed.arguments ?? [], imports, handlerFile) : undefined;
      if (parsed && parameter) {
        recordedParseCalls.add(parsed);
        parameters.push({ ...parameter, local: parameter.key, owner: activeOwner });
      }
    }
    if (current.type === "VariableDeclarator" && current.id?.type === "Identifier" && current.id.name) {
      const header = parametersOnly ? undefined : headerName(current.init, constants, bindings, imports);
      if (header && includeRequestHeader(header)) headerBindings.set(current.id.name, header);
      const parsed = parseCall(current.init);
      const parameter = parsed ? parameterFrom(parsed.arguments ?? [], imports, handlerFile) : undefined;
      if (parsed && parameter) {
        recordedParseCalls.add(parsed);
        parameters.push({ ...parameter, local: current.id.name, owner: activeOwner });
      }
    }
    if (current.type === "CallExpression" && current.callee?.type === "MemberExpression" && current.callee.object?.name === "ctx" && current.callee.property?.name) {
      if (current.callee.property.name === "parse") {
        if (!recordedParseCalls.has(current)) {
          const parameter = parameterFrom(current.arguments ?? [], imports, handlerFile);
          if (parameter) parameters.push(parameter);
        }
      } else if (!parametersOnly) {
        if (current.callee.property.name === "fail" && !recordedFailNodes.has(current)) {
          failures.push(...failureFrom(current.arguments ?? [], constants, bindings));
        } else if (isSuccessKind(current.callee.property.name)) {
          const produced = successFrom(current.callee.property.name, current.arguments ?? [], constants, bindings);
          const data = current.callee.property.name === "json" ? jsonValueSchema(current.arguments?.[0], functions, constants, bindings, imports, handlerFile, new Set(), handlerLocals) : undefined;
          successes.push(...(data ? produced.map((record) => ({ ...record, data })) : produced));
        } else if (!conditional && current.callee.property.name === "header") {
          const name = literalString(current.arguments?.[0], constants, bindings);
          const value = literalString(current.arguments?.[1], constants, bindings);
          if (name && value) headers.push({ name, value });
        }
      }
    }
    if (current.type === "CallExpression" && current.callee?.type === "Identifier" && current.callee.name) {
      calls.push({ name: current.callee.name, args: current.arguments ?? [] });
    }
    const readHeader = parametersOnly ? undefined : headerName(current, constants, bindings, imports);
    if (readHeader && includeRequestHeader(readHeader)) requestHeaders.push({ name: readHeader, required: false });
    if (current.type === "IfStatement" || current.type === "ConditionalExpression") {
      if (!parametersOnly && current.type === "IfStatement") pendingIfs.push(current);
      visit(current.test, conditional);
      visit(current.consequent, true);
      visit(current.alternate, true);
      return;
    }
    if (current.type === "LogicalExpression" && (current.operator === "&&" || current.operator === "||")) {
      visit(current.left, conditional);
      visit(current.right, true);
      return;
    }
    if (current.type === "CatchClause" || current.type === "SwitchCase" || current.type === "ForStatement" || current.type === "WhileStatement" || current.type === "DoWhileStatement" || current.type === "ForOfStatement" || current.type === "ForInStatement") {
      for (const value of Object.values(current)) {
        if (Array.isArray(value)) value.forEach((item) => visit(item, true));
        else visit(value, true);
      }
      return;
    }
    for (const value of Object.values(current)) {
      if (Array.isArray(value)) value.forEach((item) => visit(item, conditional));
      else visit(value, conditional);
    }
  };
  visit(fn);
  for (const statement of pendingIfs) {
    if (!containsFail(statement.consequent)) continue;
    for (const name of missingIdentifiers(statement.test)) {
      const header = headerBindings.get(name);
      if (header) requestHeaders.push({ name: header, required: true });
    }
  }
  for (const call of calls) {
    const imported = functions.get(call.name) ? undefined : moduleFacts(imports.get(call.name));
    const next = functions.get(call.name) ?? imported?.functions.get(exportedImportName(imports, call.name));
    if (!next || seen.has(next) || depth >= 6) continue;
    const callbacks = parametersOnly ? undefined : callbackResults(next, call.args, functions, constants, bindings, imports, handlerFile, seen, handlerLocals);
    const previousCallbacks = activeCallbacks;
    if (callbacks) activeCallbacks = callbacks;
    try {
      collect(
        next,
        imported?.functions ?? functions,
        imported?.constants ?? constants,
        callBindings(next, call.args, constants, bindings),
        imported?.imports ?? imports,
        imported?.file ?? handlerFile,
        parameters,
        failures,
        successes,
        headers,
        requestHeaders,
        seen,
        depth + 1,
        call.name,
        parametersOnly,
      );
    } finally {
      activeCallbacks = previousCallbacks;
    }
  }
  activeOwner = previousOwner;
  activeLocalSchemas = previousSchemas;
  activeLocalMethods = previousMethods;
  activeLocalFunctions = previousFunctions;
  activeMapValues = previousMapValues;
  activeParameterTypes = previousParameterTypes;
  activeLocalTypes = previousLocalTypes;
  activeConsts = previousConsts;
}

function callBindings(
  fn: FunctionNode,
  args: readonly Ast[],
  constants: ReadonlyMap<string, Ast>,
  caller: ReadonlyMap<string, Ast>,
) {
  const bindings = new Map(caller);
  fn.params.forEach((param, index) => {
    const node = param as Ast;
    const arg = args[index];
    if (node.type === "Identifier" && node.name && arg) {
      bindings.set(node.name, resolveValue(arg, constants, caller) ?? arg);
    }
    if (node.type === "AssignmentPattern" && node.left?.type === "Identifier" && node.left.name) {
      bindings.set(node.left.name, arg ? resolveValue(arg, constants, caller) ?? arg : node.right ?? node.left);
    }
  });
  return bindings;
}

function parseCall(expr: Ast | undefined): Ast | undefined {
  const value = expr ? unwrap(expr) : undefined;
  if (!value) return undefined;
  if (value.type === "AwaitExpression") return parseCall(value.argument);
  if (value.type === "CallExpression" && value.callee?.type === "MemberExpression" && value.callee.object?.name === "ctx" && value.callee.property?.name === "parse") return value;
  return undefined;
}

function parameterFrom(
  args: { type?: string; value?: unknown; name?: string; object?: { type?: string; name?: string }; property?: { type?: string; name?: string } }[],
  imports: ReadonlyMap<string, string>,
  handlerFile: string,
): ParameterRecord | undefined {
  const schema = args[0];
  const part = args[2];
  if (part?.type !== "StringLiteral" || typeof part.value !== "string" || !parts.has(part.value as RequestPart)) return undefined;
  const binding = schema?.type === "Identifier" ? schema.name
    : schema?.type === "MemberExpression" && schema.object?.type === "Identifier" ? schema.object.name : undefined;
  const key = schema?.type === "Identifier" ? schema.name : schema?.property?.type === "Identifier" ? schema.property.name : undefined;
  if (!binding || !key) return undefined;
  return {
    part: part.value as RequestPart,
    key,
    binding,
    bindingFile: imports.get(binding) ?? handlerFile,
  };
}

function isSuccessKind(name: string): name is SuccessKind {
  return successKinds.has(name);
}
const successKinds: ReadonlySet<string> = new Set<SuccessKind>(["json", "empty", "file", "text", "stream", "redirect"]);
const parsedModules = new Map<string, { file: string; functions: Map<string, FunctionNode>; constants: Map<string, Ast>; imports: Map<string, string>; exports: ReturnType<typeof exportMap> }>();

function moduleFacts(file: string | undefined) {
  if (!file || !file.endsWith(".ts")) return undefined;
  return readModuleFacts(file);
}

function readModuleFacts(file: string) {
  const cached = parsedModules.get(file);
  if (cached) return cached;
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  const facts = { file, functions: functionMap(tree), constants: constantMap(tree), imports: importsOf(tree, file), exports: exportMap(tree, file) };
  parsedModules.set(file, facts);
  return facts;
}

function successFrom(kind: SuccessKind, args: readonly Ast[], constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>): SuccessRecord[] {
  if (kind === "json") return statusRecords(kind, args[1], 200, constants, bindings);
  if (kind === "empty" || kind === "redirect") return statusRecords(kind, args[0], undefined, constants, bindings);
  if (kind === "stream") return withContentType(statusRecords(kind, args[2], 200, constants, bindings), contentTypesFrom(args[1], constants, bindings));
  return optionRecords(kind, args[1], constants, bindings);
}

function statusRecords(kind: SuccessKind, expr: Ast | undefined, fallback: number | undefined, constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>): SuccessRecord[] {
  if (!expr && fallback !== undefined) return [{ status: fallback, kind }];
  const statuses = literalStatuses(expr, constants, bindings);
  if (!statuses) return [{ status: 0, kind, dynamicStatus: true }];
  return statuses.map((status) => ({ status, kind }));
}

function optionRecords(kind: SuccessKind, options: Ast | undefined, constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>): SuccessRecord[] {
  const value = resolveValue(options, constants, bindings);
  if (value?.type !== "ObjectExpression") return [{ status: 0, kind, dynamicStatus: true, dynamicContentType: true }];
  const status = objectProperty(value, "status");
  const records = status ? statusRecords(kind, status, undefined, constants, bindings) : [{ status: 200, kind }];
  const contentProperty = objectProperty(value, "contentType");
  const content = contentProperty
    ? contentTypesFrom(contentProperty, constants, bindings)
    : kind === "text"
      ? { literals: ["text/plain; charset=utf-8"], dynamic: false }
      : { literals: [], dynamic: true };
  return withContentType(records, content);
}

function withContentType(records: readonly SuccessRecord[], content: { literals: string[]; dynamic: boolean }): SuccessRecord[] {
  if (!content.literals.length) return records.map((record) => ({ ...record, ...(content.dynamic ? { dynamicContentType: true } : {}) }));
  return content.literals.flatMap((contentType) => records.map((record) => ({
    ...record,
    contentType,
    ...(content.dynamic ? { dynamicContentType: true } : {}),
  })));
}

function contentTypesFrom(expr: Ast | undefined, constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>, seen = new Set<Ast>()): { literals: string[]; dynamic: boolean } {
  const value = resolveValue(expr, constants, bindings);
  if (!value || seen.has(value)) return { literals: [], dynamic: true };
  if (value.type === "StringLiteral" && typeof value.value === "string") return { literals: [value.value], dynamic: false };
  const next = new Set(seen);
  next.add(value);
  if (value.type === "ConditionalExpression") {
    const yes = contentTypesFrom(value.consequent, constants, bindings, next);
    const no = contentTypesFrom(value.alternate, constants, bindings, next);
    return { literals: [...new Set([...yes.literals, ...no.literals])], dynamic: yes.dynamic || no.dynamic };
  }
  if (value.type === "LogicalExpression" && (value.operator === "||" || value.operator === "??")) {
    const right = contentTypesFrom(value.right, constants, bindings, next);
    return { literals: right.literals, dynamic: true };
  }
  return { literals: [], dynamic: true };
}

const ambientRequestHeaders = new Set(["host", "user-agent", "origin", "authorization", "content-type", "content-length", "cookie", "accept", "accept-language"]);

export function uniqueRequestHeaders(records: readonly RequestHeaderRecord[]) {
  const required = new Map<string, boolean>();
  for (const record of records) required.set(record.name, (required.get(record.name) ?? false) || record.required);
  return [...required.entries()].map(([name, isRequired]) => ({ name, required: isRequired }));
}

function includeRequestHeader(name: string) {
  const normalized = name.toLowerCase();
  if (ambientRequestHeaders.has(normalized)) return false;
  return normalized.startsWith("x-sitenera-") || normalized === "if-none-match" || normalized === "if-match";
}

function headerName(
  expr: Ast | undefined,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
) {
  const value = expr ? unwrap(expr) : undefined;
  if (!value) return undefined;
  if (value.type === "LogicalExpression" && (value.operator === "??" || value.operator === "||")) return headerName(value.left, constants, bindings, imports);
  if (value.type !== "CallExpression" || value.callee?.type !== "MemberExpression" || value.callee.computed || value.callee.property?.name !== "get") return undefined;
  const headers = value.callee.object;
  if (headers?.type !== "MemberExpression" || headers.computed || headers.object?.name !== "ctx" || headers.property?.name !== "headers") return undefined;
  return headerLiteral(value.arguments?.[0], constants, bindings, imports);
}

function headerLiteral(
  expr: Ast | undefined,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
) {
  const direct = literalString(expr, constants, bindings);
  if (direct) return direct;
  const value = resolveValue(expr, constants, bindings);
  if (value?.type !== "Identifier" || !value.name) return undefined;
  const facts = moduleFacts(imports.get(value.name));
  const init = facts?.constants.get(value.name);
  return init && facts ? literalString(init, facts.constants, new Map()) : undefined;
}

function missingIdentifiers(expr: Ast | undefined, names: string[] = []) {
  if (!expr) return names;
  const current = unwrap(expr);
  if (current.type === "UnaryExpression" && current.operator === "!" && current.argument?.type === "Identifier" && current.argument.name) {
    names.push(current.argument.name);
    return names;
  }
  if (current.type === "LogicalExpression" && current.operator === "||") {
    missingIdentifiers(current.left, names);
    missingIdentifiers(current.right, names);
  }
  return names;
}

function containsFail(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const current = node as Ast;
  if (
    current.type === "CallExpression" &&
    current.callee?.type === "MemberExpression" &&
    current.callee.object?.name === "ctx" &&
    current.callee.property?.name === "fail"
  ) return true;
  for (const value of Object.values(current)) {
    if (Array.isArray(value)) {
      if (value.some((item) => containsFail(item))) return true;
    } else if (containsFail(value)) return true;
  }
  return false;
}

function uniqueHeaders(records: readonly HeaderRecord[]) {
  const values = new Map<string, Set<string>>();
  for (const record of records) {
    const seen = values.get(record.name) ?? new Set<string>();
    seen.add(record.value);
    values.set(record.name, seen);
  }
  return [...values.entries()].flatMap(([name, seen]) => seen.size === 1 ? [{ name, value: [...seen][0] ?? "" }] : []);
}

function uniqueSuccesses(records: readonly SuccessRecord[]) {
  const seen = new Set<string>();
  return records.filter((record) => {
    const key = `${record.status}:${record.kind}:${record.contentType ?? ""}:${record.dynamicStatus ? "status" : ""}:${record.dynamicContentType ? "type" : ""}:${JSON.stringify(record.data ?? null)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function recordStructuredFailures(
  block: Ast,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  failures: FailureRecord[],
  recorded: Set<Ast>,
) {
  let headers: { name: string; value?: string }[] = [];
  for (const statement of statementsOf(block)) {
    const header = headerStatement(statement, constants, bindings);
    if (header) {
      headers.push(header);
      continue;
    }
    const fail = failCall(statement);
    if (fail) {
      recorded.add(fail);
      const details = detailsOf(fail.arguments?.[3], narrowed, constants, bindings, imports, file);
      failures.push(...failureFrom(fail.arguments ?? [], constants, bindings).map((record) => ({
        ...record,
        ...(headers.length ? { responseHeaders: headers.map((item) => ({ ...item })) } : {}),
        ...(details ? { detailFields: details.fields, detailsRequired: !details.optional, detailsExact: details.exact } : {}),
      })));
      headers = [];
      continue;
    }
    if (statement.type === "IfStatement") {
      const next = new Map(narrowed);
      const guard = instanceofNarrowing(statement.test);
      if (guard) next.set(guard.name, guard.className);
      recordNested(statement.consequent, next, constants, bindings, imports, file, failures, recorded);
      recordNested(statement.alternate, narrowed, constants, bindings, imports, file, failures, recorded);
      continue;
    }
    if (statement.type === "TryStatement") {
      recordNested(statement.block, narrowed, constants, bindings, imports, file, failures, recorded);
      recordNested(nodeBody(statement.handler), narrowed, constants, bindings, imports, file, failures, recorded);
      recordNested(statement.finalizer, narrowed, constants, bindings, imports, file, failures, recorded);
      continue;
    }
    if (statement.type === "BlockStatement") recordStructuredFailures(statement, narrowed, constants, bindings, imports, file, failures, recorded);
  }
}

function recordNested(
  node: Ast | undefined,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  failures: FailureRecord[],
  recorded: Set<Ast>,
) {
  if (!node) return;
  if (node.type === "BlockStatement") recordStructuredFailures(node, narrowed, constants, bindings, imports, file, failures, recorded);
  else recordStructuredFailures({ body: [node] }, narrowed, constants, bindings, imports, file, failures, recorded);
}

function headerStatement(statement: Ast, constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>) {
  const call = statement.type === "ExpressionStatement" ? statement.expression : undefined;
  if (!isCtxCall(call, "header")) return undefined;
  const name = literalString(call.arguments?.[0], constants, bindings);
  if (!name) return undefined;
  const value = literalString(call.arguments?.[1], constants, bindings);
  return { name, ...(value ? { value } : {}) };
}

function failCall(statement: Ast) {
  if (isCtxCall(statement, "fail")) return statement;
  const expression = statement.type === "ExpressionStatement" ? statement.expression : statement.type === "ReturnStatement" ? statement.argument : undefined;
  return isCtxCall(expression, "fail") ? expression : undefined;
}

function isCtxCall(expr: Ast | undefined, name: string): expr is Ast & { type: "CallExpression" } {
  return Boolean(expr?.type === "CallExpression" && expr.callee?.type === "MemberExpression" && expr.callee.object?.name === "ctx" && expr.callee.property?.name === name);
}

function instanceofNarrowing(test: Ast | undefined) {
  const value = test ? unwrap(test) : undefined;
  if (value?.type !== "BinaryExpression" || value.operator !== "instanceof") return undefined;
  if (value.left?.type !== "Identifier" || !value.left.name || value.right?.type !== "Identifier" || !value.right.name) return undefined;
  return { name: value.left.name, className: value.right.name };
}

type DetailSchema = Record<string, unknown>;
type DetailShape = { optional: boolean; exact: boolean; fields: { key: string; schema: DetailSchema }[] };

function detailsOf(
  expr: Ast | undefined,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
): DetailShape | undefined {
  if (!expr) return undefined;
  const value = unwrap(expr);
  if (value.type === "Identifier" && value.name === "undefined") return undefined;
  if (value.type === "ConditionalExpression") {
    const yes = detailsOf(value.consequent, narrowed, constants, bindings, imports, file);
    const no = detailsOf(value.alternate, narrowed, constants, bindings, imports, file);
    const found = yes ?? no;
    return found ? { ...found, optional: true } : undefined;
  }
  const object = readObject(value, narrowed, constants, bindings, imports, file);
  return object && object.fields.length ? { optional: false, exact: object.exact, fields: object.fields } : undefined;
}

function readObject(
  expr: Ast,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType> = new Map(),
  functions?: ReadonlyMap<string, FunctionNode>,
  seen?: Set<FunctionNode>,
) {
  if (expr.type !== "ObjectExpression") return undefined;
  const fields: { key: string; schema: DetailSchema; optional: boolean }[] = [];
  let exact = true;
  for (const property of expr.properties ?? []) {
    if (property.type === "SpreadElement") {
      const spread = readSpread(property.argument, narrowed, constants, bindings, imports, file, locals, functions, seen);
      if (!spread) {
        exact = false;
        continue;
      }
      fields.push(...spread.fields.map((field) => ({ ...field, optional: spread.optional || field.optional })));
      continue;
    }
    if (property.type !== "ObjectProperty" || property.computed || !property.value) {
      exact = false;
      continue;
    }
    const key = property.key?.type === "Identifier" ? property.key.name : property.key?.type === "StringLiteral" && typeof property.key.value === "string" ? property.key.value : undefined;
    if (!key) continue;
    fields.push({ key, optional: false, schema: valueSchema(property.value, narrowed, constants, bindings, imports, file, locals, functions, seen) });
  }
  return { exact, fields };
}

function readSpread(
  expr: Ast | undefined,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType> = new Map(),
  functions?: ReadonlyMap<string, FunctionNode>,
  seen?: Set<FunctionNode>,
) {
  if (!expr) return undefined;
  const value = unwrap(expr);
  if (value.type === "ObjectExpression") {
    const object = readObject(value, narrowed, constants, bindings, imports, file, locals, functions, seen);
    return object ? { ...object, optional: false } : undefined;
  }
  if (value.type === "ConditionalExpression" && value.consequent && value.alternate) {
    const yes = unwrap(value.consequent);
    const no = unwrap(value.alternate);
    const yesEmpty = isEmptyObject(yes);
    const noEmpty = isEmptyObject(no);
    const filled = noEmpty ? readObject(yes, narrowed, constants, bindings, imports, file, locals, functions, seen) : yesEmpty ? readObject(no, narrowed, constants, bindings, imports, file, locals, functions, seen) : undefined;
    if (filled) return { ...filled, optional: true };
  }
  return objectFieldsFromType(value, locals, file);
}

function isEmptyObject(expr: Ast) {
  return expr.type === "ObjectExpression" && (expr.properties ?? []).length === 0;
}

function objectFieldsFromType(expr: Ast, locals: ReadonlyMap<string, LocalType>, file: string) {
  if (expr.type !== "Identifier" || !expr.name) return undefined;
  const local = locals.get(expr.name);
  const annotated = annotationSchema(local?.node, local?.file ?? file, new Set());
  const schema = annotated?.type === "object" && annotated.properties ? annotated : localSchema(expr.name);
  if (schema?.type !== "object" || !schema.properties || typeof schema.properties !== "object") return undefined;
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === "string") : []);
  return {
    optional: false,
    exact: schema.additionalProperties === false,
    fields: Object.entries(schema.properties as Record<string, DetailSchema>).map(([key, property]) => ({ key, schema: property, optional: !required.has(key) })),
  };
}

function valueSchema(
  expr: Ast,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType> = new Map(),
  functions?: ReadonlyMap<string, FunctionNode>,
  seen: Set<FunctionNode> = new Set(),
): DetailSchema {
  const value = resolveValue(expr, constants, bindings) ?? unwrap(expr);
  if (inferringValues.has(value)) return {};
  inferringValues.add(value);
  try {
  if (value.type === "AwaitExpression" && value.argument) return valueSchema(value.argument, narrowed, constants, bindings, imports, file, locals, functions, seen);
  if (value.type === "TSNonNullExpression" && value.expression) {
    const asserted = stripNullish(valueSchema(value.expression, narrowed, constants, bindings, imports, file, locals, functions, seen));
    if (asserted) return asserted;
    const fallback = nonNullCallSchema(value.expression, functions, imports, file);
    if (fallback) return fallback;
  }
  if (value.type === "StringLiteral" && typeof value.value === "string") return { type: "string", const: value.value };
  if (value.type === "NumericLiteral" && typeof value.value === "number") return { type: Number.isInteger(value.value) ? "integer" : "number", const: value.value };
  if (value.type === "BooleanLiteral" && typeof value.value === "boolean") return { type: "boolean", const: value.value };
  if (value.type === "NullLiteral") return { type: "null" };
  if (value.type === "Identifier" && value.name === "undefined") return { type: "undefined" };
  if (value.type === "NewExpression" && value.callee?.type === "Identifier" && value.callee.name === "URL") {
    return { type: "object", properties: { href: { type: "string" }, origin: { type: "string" }, protocol: { type: "string" }, hostname: { type: "string" } } };
  }
  if (value.type === "ArrayExpression") {
    const spread = spreadArray(value, narrowed, constants, bindings, imports, file, locals, functions, seen);
    if (spread) return spread;
    const elements = value.elements ?? [];
    if (!elements.length) return { type: "array", maxItems: 0 };
    const bounds = { minItems: elements.length, maxItems: elements.length };
    if (elements.some((element) => !element)) return { type: "array", items: {}, ...bounds };
    const items = elements.map((element) => valueSchema(element, narrowed, constants, bindings, imports, file, locals, functions, seen));
    if (items.some((item) => !item.type && !item.oneOf)) return { type: "array", items: {}, ...bounds };
    const unique = [...new Map(items.map((item) => [JSON.stringify(item), item])).values()];
    return unique.length === 1 ? { type: "array", items: unique[0] ?? {}, ...bounds } : { type: "array", prefixItems: items, ...bounds };
  }
  if (value.type === "ObjectExpression") {
    const object = readObject(value, narrowed, constants, bindings, imports, file, locals, functions, seen);
    if (!object) return {};
    const required = [...new Set(object.fields.filter((field) => !field.optional).map((field) => field.key))];
    return {
      type: "object",
      ...(required.length ? { required } : {}),
      properties: Object.fromEntries(object.fields.map((field) => [field.key, field.schema])),
      ...(object.exact ? { additionalProperties: false } : {}),
    };
  }
  if (value.type === "MemberExpression" && !value.computed && value.property?.type === "Identifier" && value.property.name) {
    if (value.property.name === "length" && value.object) {
      const collection = valueSchema(value.object, narrowed, constants, bindings, imports, file, locals, functions, seen);
      const branches = collection.type === "array" || collection.type === "string"
        ? [collection]
        : Array.isArray(collection.oneOf) && collection.oneOf.length && (collection.oneOf as DetailSchema[]).every((item) => item.type === "array" || item.type === "string")
          ? collection.oneOf as DetailSchema[]
          : undefined;
      if (branches) {
        const minimums = branches.map((item) => item.type === "array" ? item.minItems : item.minLength);
        const maximums = branches.map((item) => item.type === "array" ? item.maxItems : item.maxLength);
        const minimum = minimums.every((item) => typeof item === "number") ? Math.min(...minimums as number[]) : 0;
        const maximum = maximums.every((item) => typeof item === "number") ? Math.max(...maximums as number[]) : undefined;
        return { type: "integer", minimum, ...(typeof maximum === "number" ? { maximum } : {}) };
      }
    }
  }
  if (value.type === "MemberExpression" && value.computed && value.object) {
    const collection = valueSchema(value.object, narrowed, constants, bindings, imports, file, locals, functions, seen);
    const items = collection.type === "array" && !collection.prefixItems ? collection.items as DetailSchema | undefined : undefined;
    if (items?.type || items?.oneOf) return { oneOf: [items, { type: "undefined" }] };
  }
  if ((value.type === "MemberExpression" || value.type === "OptionalMemberExpression") && value.optional && !value.computed && value.object && value.property?.type === "Identifier" && value.property.name) {
    const property = optionalProperty(valueSchema(value.object, narrowed, constants, bindings, imports, file, locals, functions, seen), value.property.name);
    if (property) return property;
  }
  if (value.type === "MemberExpression" && !value.computed && value.object?.type === "Identifier" && value.object.name && value.property?.type === "Identifier" && value.property.name) {
    const local = locals.get(value.object.name);
    const property = typePropertySchema(local?.node, value.property.name, local?.file ?? file, new Set());
    if (property) return property;
    const objectSchema = local ? applyDiscriminant(value.object.name, applyIncluded(value.object.name, annotationSchema(local.node, local.file, new Set()))) : undefined;
    const fromUnion = propertyFromSchema(objectSchema, value.property.name);
    if (fromUnion?.type || fromUnion?.oneOf) return fromUnion;
    const parsed = activeOwner ? activeParsedProperties?.get(`${activeOwner}:${value.object.name}.${value.property.name}`) : undefined;
    if (parsed && Object.keys(parsed).length) return parsed;
    const className = narrowed.get(value.object.name);
    const schema = className ? classFieldSchema(className, value.property.name, imports, file) : undefined;
    if (schema) return schema;
    const inferred = propertyFromSchema(localSchema(value.object.name), value.property.name);
    if (inferred && (inferred.type || inferred.oneOf || Object.keys(inferred).length > 0)) return inferred;
  }
  if (value.type === "MemberExpression" && !value.computed && !value.optional && value.object && value.object.type !== "Identifier" && value.property?.type === "Identifier" && value.property.name) {
    const property = propertyFromSchema(valueSchema(value.object, narrowed, constants, bindings, imports, file, locals, functions, seen), value.property.name);
    if (property && (property.type || property.oneOf || Object.keys(property).length > 0)) return property;
  }
  if (value.type === "Identifier" && value.name) {
    const local = locals.get(value.name);
    const typed = annotationSchema(local?.node, local?.file ?? file, new Set());
    const known = localSchema(value.name);
    if (typed?.type === "array" && !itemSchema(typed) && known?.type === "array" && itemSchema(known)) return known;
    if (typed?.type) return typed;
    if (known?.type || known?.oneOf) return known;
    if (!resolvingConstants.has(value.name)) {
      const imported = moduleFacts(imports.get(value.name));
      const init = imported?.constants.get(value.name);
      if (imported && init) {
        resolvingConstants.add(value.name);
        try {
          const schema = valueSchema(init, new Map(), imported.constants, new Map(), imported.imports, imported.file, new Map(), imported.functions, seen);
          if (schema.type || schema.oneOf) return schema;
        } finally {
          resolvingConstants.delete(value.name);
        }
      }
    }
  }
  if (value.type === "TemplateLiteral") {
    if (!value.expressions?.length && value.quasis?.every((quasi) => typeof quasi.value?.cooked === "string")) {
      return { type: "string", const: value.quasis.map((quasi) => quasi.value?.cooked ?? "").join("") };
    }
    return { type: "string" };
  }
  if (value.type === "CallExpression" && !value.optional && isRandomUuid(value)) return { type: "string", format: "uuid" };
  if ((value.type === "CallExpression" || value.type === "OptionalCallExpression") && value.callee && !value.callee.computed && (value.callee.type === "MemberExpression" || value.callee.type === "OptionalMemberExpression") && value.callee.object && stringReturningMethod(value.callee.property?.name)) {
    const receiver = valueSchema(value.callee.object, narrowed, constants, bindings, imports, file, locals, functions, seen);
    const base = receiver.type === "string" ? receiver : stripNullish(receiver);
    const called = base?.type === "string" ? base : nonNullCallSchema(value.callee.object, functions, imports, file);
    if (called?.type === "string") {
      const optional = value.optional === true || value.type === "OptionalCallExpression" || value.callee.optional === true;
      return optional ? { oneOf: [{ type: "string" }, { type: "undefined" }] } : { type: "string" };
    }
  }
  if (value.type === "CallExpression" && !value.optional) {
    const mapped = arrayCallSchema(value, narrowed, constants, bindings, imports, file, locals, functions, seen);
    if (mapped) return mapped;
  }
  if (value.type === "CallExpression" && value.callee?.type === "MemberExpression" && !value.callee.computed && value.callee.property?.name === "toISOString" && value.callee.object?.type === "NewExpression" && value.callee.object.callee?.type === "Identifier" && value.callee.object.callee.name === "Date") return { type: "string" };
  if (value.type === "CallExpression" && value.callee?.type === "Identifier" && value.callee.name === "Number") return { type: "number" };
  if (value.type === "CallExpression" && value.callee?.type === "Identifier" && value.callee.name === "String") return { type: "string" };
  if (value.type === "CallExpression" && value.callee?.type === "Identifier" && (value.callee.name === "btoa" || value.callee.name === "atob")) return { type: "string" };
  if (value.type === "CallExpression" && !value.optional && value.callee?.type === "MemberExpression" && !value.callee.computed && !value.callee.optional && value.callee.object?.type === "Identifier" && value.callee.object.name === "JSON" && value.callee.property?.name === "stringify") return { type: "string" };
  if (value.type === "CallExpression" && !value.optional && value.callee?.type === "MemberExpression" && !value.callee.computed && !value.callee.optional && value.callee.object?.type === "Identifier" && value.callee.object.name === "Object" && value.callee.property?.name === "fromEntries") {
    const pairs = value.arguments?.[0] ? valueSchema(value.arguments[0], narrowed, constants, bindings, imports, file, locals, functions, seen) : undefined;
    const entry = pairs?.type === "array" && !pairs.prefixItems ? pairs.items as DetailSchema | undefined : undefined;
    const entryValue = Array.isArray(entry?.prefixItems) ? entry.prefixItems[1] as DetailSchema | undefined : undefined;
    if (entryValue?.type || entryValue?.oneOf) return { type: "object", additionalProperties: entryValue };
  }
  if (value.type === "CallExpression" && value.callee?.type === "Identifier" && value.callee.name === "Boolean") return { type: "boolean" };
  if (value.type === "CallExpression" && value.callee?.type === "Identifier" && value.callee.name && functions) {
    const called = jsonValueSchema(value, functions, constants, bindings, imports, file, seen, locals);
    if (called?.type || called?.oneOf) return called;
  }
  if (value.type === "CallExpression" && value.callee?.type === "MemberExpression" && !value.callee.computed && !value.optional && value.callee.object?.type === "Identifier" && value.callee.object.name === "Math" && value.arguments?.length === 1 && numericMath(value.callee.property?.name)) {
    const argument = valueSchema(value.arguments[0] ?? {}, narrowed, constants, bindings, imports, file, locals, functions, seen);
    if (argument.type === "number" || argument.type === "integer") return { type: "number" };
  }
  if (value.type === "CallExpression" && value.callee?.type === "MemberExpression" && !value.callee.computed && !value.optional && value.callee.object?.type === "Identifier" && value.callee.object.name === "Math" && value.arguments?.length && (value.callee.property?.name === "max" || value.callee.property?.name === "min")) {
    const args = value.arguments.map((argument) => valueSchema(argument, narrowed, constants, bindings, imports, file, locals, functions, seen));
    if (args.every((argument) => argument.type === "number" || argument.type === "integer")) return { type: "number" };
  }
  if (value.type === "BinaryExpression" && comparisonOperator(value.operator)) return { type: "boolean" };
  if (value.type === "BinaryExpression" && value.left && value.right && numericOperator(value.operator)) {
    const left = valueSchema(value.left, narrowed, constants, bindings, imports, file, locals, functions, seen);
    const right = valueSchema(value.right, narrowed, constants, bindings, imports, file, locals, functions, seen);
    if (numericSchema(left) && numericSchema(right)) {
      if (typeof left.const === "number" && typeof right.const === "number") {
        const result = foldedNumber(value.operator, left.const, right.const);
        if (result !== undefined) return { type: Number.isInteger(result) ? "integer" : "number", const: result };
      }
      return { type: "number" };
    }
  }
  const annotated = annotatedMethodSchema(value, locals, file);
  if (annotated) return annotated;
  const methodSchema = methodCallSchema(value, seen);
  if (methodSchema) return methodSchema;
  const chained = functions ? chainedMethodSchema(value, functions, constants, imports, file, seen) : undefined;
  if (chained) return chained;
  const mapped = mapGetSchema(value);
  if (mapped) return mapped;
  const databaseSchema = databaseCallSchema(value, file, new Map([...constants, ...bindings]));
  if (databaseSchema) return databaseSchema;
  const awaited = promiseAllSchema(value, narrowed, constants, bindings, imports, file, locals, functions, seen);
  if (awaited) return awaited;
  const continued = promiseThenSchema(value, narrowed, constants, bindings, imports, file, locals, functions, seen);
  if (continued) return continued;
  if (value.type === "CallExpression" && !value.optional && value.callee?.type === "MemberExpression" && !value.callee.computed && !value.callee.optional && value.callee.property?.name === "includes" && value.callee.object) {
    const receiver = valueSchema(value.callee.object, narrowed, constants, bindings, imports, file, locals, functions, seen);
    const base = receiver.type === "string" || receiver.type === "array" ? receiver : stripNullish(receiver);
    if (base?.type === "string" || base?.type === "array") return { type: "boolean" };
  }
  if (value.type === "LogicalExpression" && value.operator === "&&" && value.left && value.right) {
    const parts = andOperands(value).map((part) => valueSchema(part, narrowed, constants, bindings, imports, file, locals, functions, seen));
    if (parts.length && parts.every((part) => part.type === "boolean")) return { type: "boolean" };
  }
  if (value.type === "LogicalExpression" && value.operator === "??" && value.left && value.right) {
    const merged = nullishCoalesce(valueSchema(value.left, narrowed, constants, bindings, imports, file, locals, functions, seen), valueSchema(value.right, narrowed, constants, bindings, imports, file, locals, functions, seen));
    if (merged) return merged;
  }
  if (value.type === "ConditionalExpression" || (value.type === "LogicalExpression" && value.operator === "||")) {
    const savedNarrowed = activeNarrowed;
    const truthy = value.type === "ConditionalExpression" ? truthyNames(value.test) : [];
    if (truthy.length) activeNarrowed = new Set([...(savedNarrowed ?? []), ...truthy]);
    const yes = valueSchema(value.consequent ?? value.left ?? {}, narrowed, constants, bindings, imports, file, locals, functions, seen);
    activeNarrowed = savedNarrowed;
    const no = valueSchema(value.alternate ?? value.right ?? {}, narrowed, constants, bindings, imports, file, locals, functions, seen);
    if ((yes.type || yes.oneOf) && isNeverExpression(value.alternate ?? value.right, functions, imports)) return yes;
    if ((no.type || no.oneOf) && isNeverExpression(value.consequent ?? value.left, functions, imports)) return no;
    if ((yes.type || yes.oneOf) && (no.type || no.oneOf)) {
      if (JSON.stringify(yes) === JSON.stringify(no)) return yes;
      const merged = mergeArraySchemas(yes, no);
      if (merged) return merged;
      const parts = [...schemaBranches(yes), ...schemaBranches(no)];
      const unique = [...new Map(parts.map((part) => [JSON.stringify(part), part])).values()];
      return unique.length === 1 ? unique[0] ?? {} : { oneOf: unique };
    }
  }
  if (functions && value.type === "CallExpression" && !value.optional) {
    const typed = callReturnNode(value, functions, imports, file, locals);
    const schema = typed ? annotationSchema(typed.node, typed.file, new Set()) : undefined;
    if (schema?.type || schema?.oneOf) return schema;
  }
  return {};
  } finally {
    inferringValues.delete(value);
  }
}

function jsonValueSchema(
  expr: Ast | undefined,
  functions: ReadonlyMap<string, FunctionNode>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  seen: Set<FunctionNode>,
  locals: ReadonlyMap<string, LocalType> = new Map(),
): DetailSchema | undefined {
  if (!expr) return undefined;
  const value = resolveValue(expr, constants, bindings) ?? unwrap(expr);
  if (inferringJsonValues.has(value)) return undefined;
  inferringJsonValues.add(value);
  try {
  if (value.type === "AwaitExpression") return jsonValueSchema(value.argument, functions, constants, bindings, imports, file, seen, locals);
  if (value.type === "LogicalExpression" && value.operator === "??" && value.left && value.right) {
    const left = jsonValueSchema(value.left, functions, constants, bindings, imports, file, seen, locals);
    const right = jsonValueSchema(value.right, functions, constants, bindings, imports, file, seen, locals);
    return left ? nullishCoalesce(left, right ?? {}) : undefined;
  }
  if (value.type === "ConditionalExpression" || (value.type === "LogicalExpression" && value.operator === "||")) {
    const savedNarrowed = activeNarrowed;
    const truthy = value.type === "ConditionalExpression" ? truthyNames(value.test) : [];
    if (truthy.length) activeNarrowed = new Set([...(savedNarrowed ?? []), ...truthy]);
    const yes = jsonValueSchema(value.consequent ?? value.left, functions, constants, bindings, imports, file, seen, locals) ?? absentValue(value.consequent ?? value.left);
    activeNarrowed = savedNarrowed;
    const no = jsonValueSchema(value.alternate ?? value.right, functions, constants, bindings, imports, file, seen, locals) ?? absentValue(value.alternate ?? value.right);
    if (yes && !no && isNeverExpression(value.alternate ?? value.right, functions, imports)) return yes;
    if (no && !yes && isNeverExpression(value.consequent ?? value.left, functions, imports)) return no;
    if (!yes || !no) return undefined;
    return JSON.stringify(yes) === JSON.stringify(no) ? yes : { oneOf: [yes, no] };
  }
  const namespaced = namespaceCall(value, imports);
  if (namespaced && !seen.has(namespaced.fn)) {
    const schema = functionCallSchema(namespaced.fn, namespaced.facts, value, functions, constants, bindings, imports, file, seen, locals);
    if (schema?.type || schema?.oneOf) return schema;
  }
  if (value.type === "CallExpression" && value.callee?.type === "Identifier" && value.callee.name) {
    const callbackResult = activeCallbacks?.get(value.callee.name);
    if (callbackResult) return callbackResult;
    const exportName = exportedImportName(imports, value.callee.name);
    const imported = functions.get(value.callee.name) ? undefined : moduleFacts(imports.get(value.callee.name));
    const rebound = imported && !functions.get(value.callee.name) && !imported.functions.get(exportName) ? reexportedTarget(imported.file, exportName) : undefined;
    const target = functions.get(value.callee.name) ?? imported?.functions.get(exportName) ?? rebound?.fn;
    if (!target) {
      const localFn = activeLocalFunctions?.get(value.callee.name);
      if (localFn && !seen.has(localFn)) {
        const next = new Set(seen);
        next.add(localFn);
        const schema = returnedSchema(localFn, functions, constants, imports, file, next, undefined, undefined, activeLocalSchemas, activeLocalMethods);
        if (schema?.type || schema?.oneOf) return schema;
      }
      if (value.callee.name === "String") return { type: "string" };
      if (value.callee.name === "Number") return { type: "number" };
      if (value.callee.name === "Boolean") return { type: "boolean" };
      return undefined;
    }
    if (seen.has(target)) return undefined;
    const ownerFile = rebound?.file ?? imported?.file ?? file;
    return functionCallSchema(target, {
      file: ownerFile,
      functions: rebound?.functions ?? imported?.functions ?? functions,
      constants: rebound?.constants ?? imported?.constants ?? constants,
      imports: rebound?.imports ?? imported?.imports ?? imports,
    }, value, functions, constants, bindings, imports, file, seen, locals);
  }
  const schema = valueSchema(value, new Map(), constants, bindings, imports, file, locals, functions, seen);
  return schema.type || schema.oneOf ? schema : undefined;
  } finally {
    inferringJsonValues.delete(value);
  }
}

function absentValue(expr: Ast | undefined): DetailSchema | undefined {
  const value = expr ? unwrap(expr) : undefined;
  if (value?.type === "Identifier" && value.name === "undefined") return { type: "undefined" };
  if (value?.type === "NullLiteral") return { type: "null" };
  return undefined;
}

function isRandomUuid(value: Ast) {
  const callee = value.callee;
  if (callee?.type !== "MemberExpression" || callee.computed || callee.optional || callee.property?.name !== "randomUUID") return false;
  if (callee.object?.type === "Identifier" && callee.object.name === "crypto") return true;
  const object = callee.object;
  return object?.type === "MemberExpression" && !object.computed && !object.optional && object.object?.type === "Identifier" && object.object.name === "globalThis" && object.property?.name === "crypto";
}

function andOperands(expr: Ast): Ast[] {
  const value = unwrap(expr);
  if (value.type === "LogicalExpression" && value.operator === "&&" && value.left && value.right) return [...andOperands(value.left), ...andOperands(value.right)];
  return [value];
}

function stringReturningMethod(name: string | undefined) {
  return name === "slice" || name === "substring" || name === "trim" || name === "trimStart" || name === "trimEnd" || name === "toLowerCase" || name === "toUpperCase" || name === "toLocaleLowerCase" || name === "toLocaleUpperCase" || name === "replace" || name === "replaceAll" || name === "padStart" || name === "padEnd" || name === "normalize" || name === "repeat" || name === "concat" || name === "charAt";
}

function mergeArraySchemas(left: DetailSchema, right: DetailSchema) {
  if (left.type !== "array" || right.type !== "array" || left.prefixItems || right.prefixItems) return undefined;
  if (JSON.stringify(left.items ?? {}) !== JSON.stringify(right.items ?? {})) return undefined;
  const minimum = typeof left.minItems === "number" && typeof right.minItems === "number" ? Math.min(left.minItems, right.minItems) : 0;
  const maximum = typeof left.maxItems === "number" && typeof right.maxItems === "number" ? Math.max(left.maxItems, right.maxItems) : undefined;
  return {
    type: "array",
    items: left.items ?? {},
    minItems: minimum,
    ...(maximum === undefined ? {} : { maxItems: maximum }),
    ...(left.uniqueItems && right.uniqueItems ? { uniqueItems: true } : {}),
  };
}

function spreadArray(
  value: Ast,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType>,
  functions: ReadonlyMap<string, FunctionNode> | undefined,
  seen: Set<FunctionNode>,
) {
  const elements = value.elements ?? [];
  if (!elements.length || elements.some((element) => element?.type !== "SpreadElement" || !element.argument)) return undefined;
  if (elements.length !== 1) return undefined;
  const argument = elements[0]?.argument;
  if (!argument) return undefined;
  const setSource = argument.type === "NewExpression" && argument.callee?.type === "Identifier" && argument.callee.name === "Set" ? argument.arguments?.[0] : undefined;
  const source = valueSchema(setSource ?? argument, narrowed, constants, bindings, imports, file, locals, functions, seen);
  if (source.type !== "array" || source.prefixItems || !itemSchema(source)) return undefined;
  if (!setSource) return source;
  return {
    type: "array",
    items: source.items,
    uniqueItems: true,
    minItems: 0,
    ...(typeof source.maxItems === "number" ? { maxItems: source.maxItems } : {}),
  };
}

function arrayReceiver(schema: DetailSchema): DetailSchema | undefined {
  const parts = schema.type === "array" ? [schema] : Array.isArray(schema.oneOf) ? schema.oneOf as DetailSchema[] : undefined;
  if (!parts?.length || parts.some((part) => part.type !== "array" || part.prefixItems)) return undefined;
  if (parts.length === 1) return parts[0];
  const typed = parts.flatMap((part) => {
    const items = itemSchema(part);
    return items ? [items] : [];
  });
  const same = typed.length > 0 && typed.every((items) => JSON.stringify(items) === JSON.stringify(typed[0]));
  return {
    type: "array",
    items: same ? typed[0] : typed.length ? { oneOf: typed } : {},
    minItems: 0,
  };
}

function arrayCallSchema(
  value: Ast,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType>,
  functions: ReadonlyMap<string, FunctionNode> | undefined,
  seen: Set<FunctionNode>,
) {
  const callee = value.callee;
  const name = callee?.type === "MemberExpression" && !callee.computed ? callee.property?.name : undefined;
  if (!callee || callee.type !== "MemberExpression" || !callee.object || (name !== "filter" && name !== "slice" && name !== "sort" && name !== "map" && name !== "reduce" && name !== "flatMap")) return undefined;
  const receiver = arrayReceiver(valueSchema(callee.object, narrowed, constants, bindings, imports, file, locals, functions, seen));
  if (!receiver) return undefined;
  if (name === "sort") return receiver;
  if (name === "flatMap") return flatMapSchema(value, receiver, constants, imports, file, functions, seen);
  if (name === "reduce") return reduceSchema(value, receiver, narrowed, constants, bindings, imports, file, locals, functions, seen);
  if (name === "filter" || name === "slice") {
    return {
      type: "array",
      items: receiver.items ?? {},
      minItems: 0,
      ...(typeof receiver.maxItems === "number" ? { maxItems: receiver.maxItems } : {}),
      ...(receiver.uniqueItems ? { uniqueItems: true } : {}),
    };
  }
  const callback = value.arguments?.[0] ? unwrap(value.arguments[0]) : undefined;
  if (callback?.type === "Identifier" && callback.name && functions) {
    const imported = functions.get(callback.name) ? undefined : moduleFacts(imports.get(callback.name));
    const target = functions.get(callback.name) ?? imported?.functions.get(exportedImportName(imports, callback.name));
    if (!target || seen.has(target)) return undefined;
    const next = new Set(seen);
    next.add(target);
    const mapped = returnedSchema(target, imported?.functions ?? functions, imported?.constants ?? constants, imported?.imports ?? imports, imported?.file ?? file, next);
    if (!mapped?.type && !mapped?.oneOf) return undefined;
    return {
      type: "array",
      items: mapped,
      ...(typeof receiver.minItems === "number" ? { minItems: receiver.minItems } : {}),
      ...(typeof receiver.maxItems === "number" ? { maxItems: receiver.maxItems } : {}),
    };
  }
  const param = callback?.params?.[0];
  const items = itemSchema(receiver);
  if (callback && param?.type === "ObjectPattern" && items?.type === "object" && items.properties && nodeBody(callback)?.type === "BlockStatement" && (callback.type === "ArrowFunctionExpression" || callback.type === "FunctionExpression")) {
    const seeds = new Map<string, DetailSchema>();
    bindObjectPattern(param, items, seeds);
    const mapped = returnedSchema(callback as FunctionNode, functions ?? new Map(), constants, imports, file, seen, undefined, seeds, narrowedClosure());
    if (!mapped?.type && !mapped?.oneOf) return undefined;
    return {
      type: "array",
      items: mapped,
      ...(typeof receiver.minItems === "number" ? { minItems: receiver.minItems } : {}),
      ...(typeof receiver.maxItems === "number" ? { maxItems: receiver.maxItems } : {}),
    };
  }
  if (callback && param?.type === "ObjectPattern" && items?.type === "object" && items.properties && activeLocalSchemas && callback.body && nodeBody(callback)?.type !== "BlockStatement" && (callback.type === "ArrowFunctionExpression" || callback.type === "FunctionExpression")) {
    const schemas = activeLocalSchemas;
    const bound = bindObjectPattern(param, items, schemas);
    try {
      const mapped = valueSchema(nodeBody(callback)!, narrowed, constants, bindings, imports, file, locals, functions, seen);
      if (!mapped.type && !mapped.oneOf) return undefined;
      return {
        type: "array",
        items: mapped,
        ...(typeof receiver.minItems === "number" ? { minItems: receiver.minItems } : {}),
        ...(typeof receiver.maxItems === "number" ? { maxItems: receiver.maxItems } : {}),
      };
    } finally {
      for (const [name, previous] of bound) {
        if (previous.had && previous.schema) schemas.set(name, previous.schema);
        else schemas.delete(name);
      }
    }
  }
  const paramName = param?.type === "Identifier" ? param.name : undefined;
  if (!callback || !paramName || !items || !activeLocalSchemas || (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression")) return undefined;
  const schemas = activeLocalSchemas;
  const previous = schemas.get(paramName);
  const had = schemas.has(paramName);
  schemas.set(paramName, items);
  try {
    const body = nodeBody(callback);
    if (!body) return undefined;
    const mapped = body.type === "BlockStatement"
      ? returnedSchema(callback as FunctionNode, functions ?? new Map(), constants, imports, file, seen, undefined, new Map([[paramName, items]]), narrowedClosure())
      : valueSchema(body, narrowed, constants, bindings, imports, file, locals, functions, seen);
    if (!mapped?.type && !mapped?.oneOf) return undefined;
    return {
      type: "array",
      items: mapped,
      ...(typeof receiver.minItems === "number" ? { minItems: receiver.minItems } : {}),
      ...(typeof receiver.maxItems === "number" ? { maxItems: receiver.maxItems } : {}),
    };
  } finally {
    if (had && previous) schemas.set(paramName, previous);
    else schemas.delete(paramName);
  }
}

function flatMapSchema(
  value: Ast,
  receiver: DetailSchema,
  constants: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  functions: ReadonlyMap<string, FunctionNode> | undefined,
  seen: Set<FunctionNode>,
) {
  const callback = value.arguments?.[0] ? unwrap(value.arguments[0]) : undefined;
  const param = callback?.params?.[0];
  const paramName = param?.type === "Identifier" ? param.name : undefined;
  const items = itemSchema(receiver);
  if (!callback || !paramName || !items || !functions || (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression")) return undefined;
  const mapped = returnedSchema(callback as FunctionNode, functions, constants, imports, file, seen, undefined, new Map([[paramName, items]]), narrowedClosure());
  return mapped ? flatMappedItems(mapped) : undefined;
}

function flatMappedItems(schema: DetailSchema) {
  const elements: DetailSchema[] = [];
  for (const branch of schemaBranches(schema)) {
    if (branch.type !== "array") return undefined;
    if (branch.maxItems === 0) continue;
    if (Array.isArray(branch.prefixItems)) {
      for (const item of branch.prefixItems as DetailSchema[]) {
        if (!item?.type && !item?.oneOf) return undefined;
        elements.push(item);
      }
      continue;
    }
    const item = branch.items as DetailSchema | undefined;
    if (!item?.type && !item?.oneOf) return undefined;
    elements.push(item);
  }
  if (!elements.length) return { type: "array", maxItems: 0, minItems: 0 };
  const unique = [...new Map(elements.map((item) => [JSON.stringify(item), item])).values()];
  return { type: "array", items: unique.length === 1 ? unique[0] : { oneOf: unique }, minItems: 0 };
}

function bindObjectPattern(pattern: Ast, schema: DetailSchema, schemas: Map<string, DetailSchema>) {
  const properties = schema.properties as Record<string, DetailSchema>;
  const removed = new Set<string>();
  const bound = new Map<string, { had: boolean; schema?: DetailSchema }>();
  const remember = (name: string, next: DetailSchema) => {
    bound.set(name, { had: schemas.has(name), schema: schemas.get(name) });
    schemas.set(name, next);
  };
  for (const prop of pattern.properties ?? []) {
    if (prop.type !== "ObjectProperty" || prop.computed || prop.key?.type !== "Identifier" || !prop.key.name || prop.value?.type !== "Identifier" || !prop.value.name) continue;
    const field = properties[prop.key.name];
    if (field && (field.type || field.oneOf || Object.keys(field).length > 0)) remember(prop.value.name, field);
    removed.add(prop.key.name);
  }
  for (const prop of pattern.properties ?? []) {
    if (prop.type !== "RestElement" || prop.argument?.type !== "Identifier" || !prop.argument.name) continue;
    const restProperties = Object.fromEntries(Object.entries(properties).filter(([key]) => !removed.has(key)));
    const required = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === "string" && !removed.has(key)) : [];
    remember(prop.argument.name, {
      type: "object",
      ...(required.length ? { required } : {}),
      properties: restProperties,
      ...(schema.additionalProperties === false ? { additionalProperties: false } : {}),
    });
  }
  return bound;
}

function reduceSchema(
  value: Ast,
  receiver: DetailSchema,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType>,
  functions: ReadonlyMap<string, FunctionNode> | undefined,
  seen: Set<FunctionNode>,
) {
  const callback = value.arguments?.[0] ? unwrap(value.arguments[0]) : undefined;
  const initial = value.arguments?.[1];
  if (!callback || !initial || !callback.body || nodeBody(callback)?.type === "BlockStatement" || (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression") || !activeLocalSchemas) return undefined;
  const accumulator = callback.params?.[0];
  const item = callback.params?.[1];
  const accumulatorName = accumulator?.type === "Identifier" ? accumulator.name : undefined;
  const itemName = item?.type === "Identifier" ? item.name : undefined;
  const initialSchema = valueSchema(initial, narrowed, constants, bindings, imports, file, locals, functions, seen);
  const items = itemSchema(receiver);
  const schemas = activeLocalSchemas;
  const previousAccumulator = accumulatorName ? schemas.get(accumulatorName) : undefined;
  const hadAccumulator = accumulatorName ? schemas.has(accumulatorName) : false;
  const previousItem = itemName ? schemas.get(itemName) : undefined;
  const hadItem = itemName ? schemas.has(itemName) : false;
  if (accumulatorName && (initialSchema.type || initialSchema.oneOf)) schemas.set(accumulatorName, initialSchema);
  if (itemName && items) schemas.set(itemName, items);
  try {
    const reduced = valueSchema(nodeBody(callback)!, narrowed, constants, bindings, imports, file, locals, functions, seen);
    return reduced.type || reduced.oneOf ? reduced : undefined;
  } finally {
    if (accumulatorName) {
      if (hadAccumulator && previousAccumulator) schemas.set(accumulatorName, previousAccumulator);
      else schemas.delete(accumulatorName);
    }
    if (itemName) {
      if (hadItem && previousItem) schemas.set(itemName, previousItem);
      else schemas.delete(itemName);
    }
  }
}

function itemSchema(schema: DetailSchema) {
  const items = schema.items as DetailSchema | undefined;
  return items?.type || items?.oneOf ? items : undefined;
}

function mapGetSchema(value: Ast): DetailSchema | undefined {
  if (value.type !== "CallExpression" || value.optional || value.callee?.type !== "MemberExpression" || value.callee.computed || value.callee.optional || value.callee.property?.name !== "get") return undefined;
  const name = receiverName(value.callee.object);
  const found = name ? activeMapValues?.get(name) : undefined;
  return found ? { oneOf: [found, { type: "undefined" }] } : undefined;
}

function mapValueSchema(
  expr: Ast,
  constants: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  functions: ReadonlyMap<string, FunctionNode>,
  seen: Set<FunctionNode>,
) {
  const value = unwrap(expr);
  const called = value.type === "AwaitExpression" && value.argument ? unwrap(value.argument) : value;
  if (called.type !== "NewExpression" || called.callee?.type !== "Identifier" || called.callee.name !== "Map") return undefined;
  const typeArgument = called.typeParameters?.params?.[1];
  const annotated = typeArgument ? annotationSchema(typeArgument, file, new Set()) : undefined;
  if (annotated?.type || annotated?.oneOf) return annotated;
  const argument = called.arguments?.[0];
  if (!argument) return undefined;
  const source = valueSchema(argument, new Map(), constants, new Map(), imports, file, new Map(), functions, seen);
  const pair = source.type === "array" ? itemSchema(source) : undefined;
  if (pair?.type !== "array" || !Array.isArray(pair.prefixItems) || pair.prefixItems.length < 2) return undefined;
  const mapped = pair.prefixItems[1] as DetailSchema;
  return mapped?.type || mapped?.oneOf ? mapped : undefined;
}

function mapValueFromCall(
  expr: Ast,
  functions: ReadonlyMap<string, FunctionNode>,
  imports: ReadonlyMap<string, string>,
  file: string,
) {
  const value = unwrap(expr);
  const called = value.type === "AwaitExpression" && value.argument ? unwrap(value.argument) : value;
  if (called.type !== "CallExpression" || called.callee?.type !== "Identifier" || !called.callee.name) return undefined;
  const exportName = exportedImportName(imports, called.callee.name);
  const imported = functions.get(called.callee.name) ? undefined : moduleFacts(imports.get(called.callee.name));
  const rebound = imported && !functions.get(called.callee.name) && !imported.functions.get(exportName) ? reexportedTarget(imported.file, exportName) : undefined;
  const target = functions.get(called.callee.name) ?? imported?.functions.get(exportName) ?? rebound?.fn;
  return target ? mapReturnValues.get(target) : undefined;
}

function isNeverExpression(expr: Ast | undefined, functions: ReadonlyMap<string, FunctionNode> | undefined, imports: ReadonlyMap<string, string>) {
  const value = expr ? unwrap(expr) : undefined;
  if (!value || value.type !== "CallExpression" || value.callee?.type !== "Identifier" || !value.callee.name || !functions) return false;
  const imported = functions.get(value.callee.name) ? undefined : moduleFacts(imports.get(value.callee.name));
  const target = functions.get(value.callee.name) ?? imported?.functions.get(exportedImportName(imports, value.callee.name));
  return Boolean(target && explicitReturnType(target)?.type === "TSNeverKeyword");
}

function schemaBranches(schema: DetailSchema): DetailSchema[] {
  if (!Array.isArray(schema.oneOf)) return [schema];
  return (schema.oneOf as DetailSchema[]).flatMap((item) => schemaBranches(item));
}

function optionalProperty(schema: DetailSchema | undefined, name: string) {
  if (!schema?.type && !schema?.oneOf) return undefined;
  const branches = schemaBranches(schema);
  const present = branches.filter((branch) => branch.type !== "null" && branch.type !== "undefined");
  if (!present.length) return undefined;
  const props = present.map((branch) => propertyFromSchema(branch, name));
  if (props.some((part) => !part || (!part.type && !part.oneOf && Object.keys(part).length === 0))) return undefined;
  const parts = props.flatMap((part) => schemaBranches(part as DetailSchema));
  if (present.length !== branches.length) parts.push({ type: "undefined" });
  const unique = [...new Map(parts.map((part) => [JSON.stringify(part), part])).values()];
  return unique.length === 1 ? unique[0] : { oneOf: unique };
}

function nullishCoalesce(left: DetailSchema, right: DetailSchema) {
  if (!left.type && !left.oneOf) return undefined;
  const branches = schemaBranches(left);
  const kept = branches.filter((branch) => branch.type !== "null" && branch.type !== "undefined");
  if (kept.length === branches.length) return left;
  if (!right.type && !right.oneOf) return undefined;
  const parts = [...kept, ...schemaBranches(right)];
  const merged = parts.every((part) => part.type === "object" && part.properties) ? mergeObjectSchemas(parts) : undefined;
  if (merged) return merged;
  const unique = [...new Map(parts.map((part) => [JSON.stringify(part), part])).values()];
  return unique.length === 1 ? unique[0] : { oneOf: unique };
}

function mergeObjectSchemas(parts: DetailSchema[]): DetailSchema {
  const properties: Record<string, DetailSchema> = {};
  const required = new Set<string>();
  let closed = true;
  for (const part of parts) {
    if (part.additionalProperties !== false) closed = false;
    for (const [key, schema] of Object.entries(part.properties as Record<string, DetailSchema>)) {
      const previous = properties[key];
      properties[key] = previous ? combineProperty(previous, schema) ?? {} : schema;
    }
    if (Array.isArray(part.required)) {
      const keys = new Set(part.required.filter((key): key is string => typeof key === "string"));
      if (!required.size) for (const key of keys) required.add(key);
      else for (const key of [...required]) if (!keys.has(key)) required.delete(key);
    } else required.clear();
  }
  return {
    type: "object",
    ...(required.size ? { required: [...required] } : {}),
    properties,
    ...(closed ? { additionalProperties: false } : {}),
  };
}

function combineProperty(left: DetailSchema, right: DetailSchema): DetailSchema | undefined {
  if (JSON.stringify(left) === JSON.stringify(right)) return left;
  if (left.type === "array" && right.type === "array" && !left.prefixItems && !right.prefixItems) {
    if (right.maxItems === 0 && (left.items as DetailSchema | undefined)?.type) return { ...left, minItems: 0 };
    if (left.maxItems === 0 && (right.items as DetailSchema | undefined)?.type) return { ...right, minItems: 0 };
    return mergeArraySchemas(left, right);
  }
  if (left.type === "object" && right.type === "object" && left.properties && right.properties) return mergeObjectSchemas([left, right]);
  return undefined;
}

function withoutConst(schema: DetailSchema): DetailSchema {
  if (schema.const === undefined) return schema;
  const next = { ...schema };
  delete next.const;
  return next;
}

function numericMath(name: string | undefined) {
  return name === "ceil" || name === "floor" || name === "round" || name === "trunc" || name === "abs";
}

function comparisonOperator(operator: string | undefined) {
  return operator === "===" || operator === "!==" || operator === "==" || operator === "!=" || operator === "<" || operator === ">" || operator === "<=" || operator === ">=" || operator === "instanceof" || operator === "in";
}

function numericSchema(schema: DetailSchema): boolean {
  if (schema.type === "number" || schema.type === "integer") return true;
  return Array.isArray(schema.oneOf) && schema.oneOf.length > 0 && schema.oneOf.every((part) => numericSchema(part as DetailSchema));
}

function numericOperator(operator: string | undefined) {
  return operator === "+" || operator === "-" || operator === "*" || operator === "/" || operator === "%";
}

function foldedNumber(operator: string | undefined, left: number, right: number) {
  const result = operator === "+" ? left + right : operator === "-" ? left - right : operator === "*" ? left * right : operator === "/" ? left / right : operator === "%" ? left % right : undefined;
  return typeof result === "number" && Number.isFinite(result) ? result : undefined;
}

function promiseThenSchema(
  value: Ast,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType>,
  functions: ReadonlyMap<string, FunctionNode> | undefined,
  seen: Set<FunctionNode>,
) {
  if (value.type !== "CallExpression" || value.optional || value.callee?.type !== "MemberExpression" || value.callee.computed || value.callee.optional || value.callee.property?.name !== "then" || !value.callee.object || !activeLocalSchemas) return undefined;
  const callback = value.arguments?.[0] ? unwrap(value.arguments[0]) : undefined;
  if (!callback?.body || (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression")) return undefined;
  const resolved = valueSchema(value.callee.object, narrowed, constants, bindings, imports, file, locals, functions, seen);
  if (!resolved.type && !resolved.oneOf) return undefined;
  const param = callback.params?.[0];
  const name = param?.type === "Identifier" ? param.name : undefined;
  if (!name) return undefined;
  const schemas = activeLocalSchemas;
  const previous = schemas.get(name);
  const had = schemas.has(name);
  schemas.set(name, resolved);
  try {
    const mapped = nodeBody(callback)?.type === "BlockStatement"
      ? returnedSchema(callback as FunctionNode, functions ?? new Map(), constants, imports, file, seen, undefined, new Map([[name, resolved]]), narrowedClosure())
      : valueSchema(nodeBody(callback)!, narrowed, constants, bindings, imports, file, locals, functions, seen);
    return mapped?.type || mapped?.oneOf ? mapped : undefined;
  } finally {
    if (had && previous) schemas.set(name, previous);
    else schemas.delete(name);
  }
}

function promiseAllSchema(
  value: Ast,
  narrowed: ReadonlyMap<string, string>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType>,
  functions: ReadonlyMap<string, FunctionNode> | undefined,
  seen: Set<FunctionNode>,
) {
  if (value.type !== "CallExpression" || value.optional || value.callee?.type !== "MemberExpression" || value.callee.computed || value.callee.optional) return undefined;
  if (value.callee.object?.type !== "Identifier" || value.callee.object.name !== "Promise" || value.callee.property?.name !== "all") return undefined;
  const argument = value.arguments?.[0] ? unwrap(value.arguments[0]) : undefined;
  if (argument?.type !== "ArrayExpression") {
    const schema = argument ? valueSchema(argument, narrowed, constants, bindings, imports, file, locals, functions, seen) : undefined;
    return schema?.type === "array" && (schema.prefixItems || itemSchema(schema)) ? schema : undefined;
  }
  if (!argument.elements?.length || argument.elements.some((element) => !element)) return undefined;
  const items = argument.elements.map((element) => valueSchema(element ?? {}, narrowed, constants, bindings, imports, file, locals, functions, seen));
  if (items.some((item) => !item.type && !item.oneOf)) return undefined;
  return { type: "array", prefixItems: items, minItems: items.length, maxItems: items.length };
}

function databaseCallSchema(value: Ast, file: string, bindings: ReadonlyMap<string, Ast>) {
  if (value.type !== "CallExpression" || value.optional || value.callee?.type !== "MemberExpression" || value.callee.computed || value.callee.optional) return undefined;
  const name = value.callee.property?.name;
  if (!isPrepareChain(value.callee.object, bindings)) return undefined;
  if (name === "run") return databaseResultSchema();
  if (name !== "all" && name !== "getResult" && name !== "get" && name !== "first") return undefined;
  const typeArgument = value.typeParameters?.params?.[0];
  const item = typeArgument ? annotationSchema(typeArgument, file, new Set()) : undefined;
  if (!item?.type && !item?.oneOf) return undefined;
  if (name === "get") return {type:"array",items:item};
  if (name === "all" || name === "getResult") {
    return { type: "object", required: ["results"], properties: { results: { type: "array", items: item } }, additionalProperties: false };
  }
  return { oneOf: [item, { type: "null" }] };
}

function databaseResultSchema() {
  const contracts = fileURLToPath(new URL("../../../../packages/platform/capability/contracts.ts", import.meta.url));
  const alias = aliasType(contracts, "DatabaseResult");
  const schema = alias ? annotationSchema(alias, contracts, new Set()) : undefined;
  return schema?.type || schema?.oneOf ? schema : undefined;
}

function isPrepareChain(expr: Ast | undefined, bindings: ReadonlyMap<string, Ast>, seen = new Set<Ast>()): boolean {
  const value = expr ? unwrap(expr) : undefined;
  if (!value || seen.has(value)) return false;
  const next = new Set(seen).add(value);
  if (value.type === "Identifier" && value.name) return isPrepareChain(bindings.get(value.name), bindings, next);
  if (value.type === "ConditionalExpression") return isPrepareChain(value.consequent, bindings, next) && isPrepareChain(value.alternate, bindings, next);
  if (value.type !== "CallExpression") return false;
  if (value.callee?.type !== "MemberExpression" || value.callee.computed || value.callee.optional) return false;
  if (["table", "prepare"].includes(value.callee.property?.name ?? "")) return true;
  return isPrepareChain(value.callee.object, bindings, next);
}

function callbackResults(
  fn: FunctionNode,
  args: Ast[] | undefined,
  functions: ReadonlyMap<string, FunctionNode>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  seen: Set<FunctionNode>,
  locals: ReadonlyMap<string, LocalType>,
) {
  const results = new Map<string, DetailSchema>();
  fn.params.forEach((param, index) => {
    const node = (param as Ast).type === "AssignmentPattern" ? (param as Ast).left : param as Ast;
    const argument = args?.[index] ? unwrap(args[index]) : undefined;
    if (node?.type !== "Identifier" || !node.name || !argument || (argument.type !== "ArrowFunctionExpression" && argument.type !== "FunctionExpression") || !argument.body) return;
    const methods = new Map(activeLocalMethods);
    for (const [name, serviceMethods] of serviceMethodSeeds(node, argument, functions, imports, file) ?? []) methods.set(name, serviceMethods);
    const previousMethods = activeLocalMethods;
    activeLocalMethods = methods;
    try {
      const schema = nodeBody(argument)?.type === "BlockStatement"
        ? returnedSchema(argument as FunctionNode, functions, constants, imports, file, seen, activeCallbacks, activeLocalSchemas, activeLocalSchemas, methods)
        : jsonValueSchema(nodeBody(argument), functions, constants, bindings, imports, file, seen, locals);
      if (schema?.type || schema?.oneOf) results.set(node.name, schema);
    } finally {
      activeLocalMethods = previousMethods;
    }
  });
  return results.size ? results : undefined;
}

function propertyFromSchema(schema: DetailSchema | undefined, name: string): DetailSchema | undefined {
  if (!schema) return undefined;
  if (Array.isArray(schema.oneOf)) {
    const branches = (schema.oneOf as DetailSchema[]).filter((item) => item.type !== "null" && item.type !== "undefined");
    if (!branches.length) return undefined;
    const parts = branches.map((item) => propertyFromSchema(item, name));
    if (parts.some((part) => !part)) return undefined;
    const flat = parts.flatMap((part) => Array.isArray(part?.oneOf) ? part.oneOf as DetailSchema[] : [part as DetailSchema]);
    const unique = [...new Map(flat.map((part) => [JSON.stringify(part), part])).values()];
    return unique.length === 1 ? unique[0] : { oneOf: unique };
  }
  if (schema.type !== "object" || !schema.properties || typeof schema.properties !== "object") return undefined;
  return (schema.properties as Record<string, DetailSchema>)[name];
}

function annotatedMethodSchema(value: Ast, locals: ReadonlyMap<string, LocalType>, file: string) {
  const callee = value.type === "CallExpression" && !value.optional ? value.callee : undefined;
  const objectName = callee?.type === "MemberExpression" && !callee.computed && !callee.optional && callee.object?.type === "Identifier" ? callee.object.name : undefined;
  const methodName = callee?.type === "MemberExpression" && callee.property?.type === "Identifier" ? callee.property.name : undefined;
  const local = objectName ? locals.get(objectName) ?? activeParameterTypes?.get(objectName) : undefined;
  if (!local || !methodName) return undefined;
  const returned = methodReturnNode(local.node, methodName, local.file, new Set()) ?? capabilityReturn(local.node, methodName);
  if (!returned) return undefined;
  const schema = annotationSchema(returned.node, returned.file, new Set());
  return schema?.type || schema?.oneOf ? schema : undefined;
}

function methodReturnNode(typeNode: Ast | undefined, method: string, file: string, seen: Set<string>): { node: Ast; file: string } | undefined {
  if (!typeNode?.type) return undefined;
  if (typeNode.type === "TSTypeAnnotation" || typeNode.type === "TSParenthesizedType" || (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly")) {
    return methodReturnNode(typeNode.typeAnnotation, method, file, seen);
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "Readonly" && typeNode.typeParameters?.params?.[0]) {
    return methodReturnNode(typeNode.typeParameters.params[0], method, file, seen);
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name) {
    const name = typeNode.typeName.name;
    if (seen.has(name)) return undefined;
    const next = new Set(seen);
    next.add(name);
    const local = aliasType(file, name);
    if (local) return methodReturnNode(applyTypeArguments(local, aliasTypeParams(file, name), typeNode.typeParameters?.params), method, file, next);
    const reexported = reexportedType(file, name);
    if (reexported) return methodReturnNode(applyTypeArguments(reexported.node, aliasTypeParams(reexported.file, name), typeNode.typeParameters?.params), method, reexported.file, next);
    const imported = importedClassFile(file, name);
    const importedType = imported ? aliasType(imported, name) : undefined;
    if (imported && importedType) return methodReturnNode(applyTypeArguments(importedType, aliasTypeParams(imported, name), typeNode.typeParameters?.params), method, imported, next);
    const importedReexport = imported ? reexportedType(imported, name) : undefined;
    if (importedReexport) return methodReturnNode(applyTypeArguments(importedReexport.node, aliasTypeParams(importedReexport.file, name), typeNode.typeParameters?.params), method, importedReexport.file, next);
    return undefined;
  }
  if (typeNode.type === "TSIntersectionType") {
    for (const part of typeNode.types ?? []) {
      const found = methodReturnNode(part, method, file, seen);
      if (found) return found;
    }
    return undefined;
  }
  if (typeNode.type !== "TSTypeLiteral") return undefined;
  for (const member of typeNode.members ?? []) {
    const key = member.key?.type === "Identifier" ? member.key.name : undefined;
    if (key !== method) continue;
    const signature = member.type === "TSMethodSignature" ? member.typeAnnotation : member.typeAnnotation?.typeAnnotation?.type === "TSFunctionType" ? member.typeAnnotation.typeAnnotation.typeAnnotation ?? member.typeAnnotation.typeAnnotation.returnType : undefined;
    const annotation = signature?.type === "TSTypeAnnotation" ? signature.typeAnnotation : undefined;
    if (!annotation) return undefined;
    const unwrapped = annotation.type === "TSTypeReference" && annotation.typeName?.type === "Identifier" && annotation.typeName.name === "Promise" && annotation.typeParameters?.params?.[0] ? annotation.typeParameters.params[0] : annotation;
    return { node: unwrapped, file };
  }
  return undefined;
}

function chainedMethodSchema(
  value: Ast,
  functions: ReadonlyMap<string, FunctionNode>,
  constants: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  seen: Set<FunctionNode>,
) {
  if (value.type !== "CallExpression" || value.optional || value.callee?.type !== "MemberExpression" || value.callee.computed || value.callee.optional || !value.callee.object || value.callee.object.type === "Identifier" || value.callee.property?.type !== "Identifier" || !value.callee.property.name) return undefined;
  const methods = methodsFromCall(value.callee.object, functions, constants, imports, file);
  const target = methods?.get(value.callee.property.name);
  if (!target || seen.has(target.fn)) return undefined;
  const next = new Set(seen);
  next.add(target.fn);
  const schema = returnedSchema(target.fn, target.functions, target.constants, target.imports, target.file, next, undefined, undefined, undefined, methodSeedMap(methods, target.enclosingMethods), target.locals);
  return schema?.type || schema?.oneOf ? schema : undefined;
}

function methodCallSchema(value: Ast, seen: Set<FunctionNode>) {
  const callee = value.type === "CallExpression" && !value.optional ? value.callee : undefined;
  const objectName = callee?.type === "MemberExpression" && !callee.computed && !callee.optional ? receiverName(callee.object) : undefined;
  const methodName = callee?.type === "MemberExpression" && callee.property?.type === "Identifier" ? callee.property.name : undefined;
  const target = objectName && methodName ? activeLocalMethods?.get(objectName)?.get(methodName) : undefined;
  if (!target || seen.has(target.fn)) return undefined;
  const next = new Set(seen);
  next.add(target.fn);
  const siblings = objectName ? activeLocalMethods?.get(objectName) : undefined;
  const schema = returnedSchema(target.fn, target.functions, target.constants, target.imports, target.file, next, undefined, undefined, undefined, methodSeedMap(siblings, target.enclosingMethods), target.locals);
  return schema?.type || schema?.oneOf ? schema : undefined;
}

function parameterArgumentSchemas(
  fn: FunctionNode,
  args: readonly Ast[] | undefined,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  locals: ReadonlyMap<string, LocalType>,
  functions: ReadonlyMap<string, FunctionNode>,
  seen: Set<FunctionNode>,
) {
  const seeds = new Map<string, DetailSchema>();
  fn.params.forEach((param, index) => {
    const node = (param as Ast).type === "AssignmentPattern" ? (param as Ast).left : param as Ast;
    const argument = args?.[index];
    if (node?.type !== "Identifier" || !node.name || !argument) return;
    const schema = valueSchema(argument, new Map(), constants, bindings, imports, file, locals, functions, seen);
    if (schema.type || schema.oneOf) seeds.set(node.name, schema);
  });
  return seeds.size ? seeds : undefined;
}

function serviceMethodSeeds(
  param: Ast,
  argument: Ast,
  functions: ReadonlyMap<string, FunctionNode>,
  imports: ReadonlyMap<string, string>,
  file: string,
) {
  const annotation = declaredType(param);
  if (annotation?.type !== "TSFunctionType") return undefined;
  const seeds = new Map<string, ReadonlyMap<string, MethodTarget>>();
  (annotation.parameters ?? annotation.params ?? []).forEach((serviceParam, index) => {
    const declared = serviceParam.type === "AssignmentPattern" ? serviceParam.left : serviceParam;
    const arrow = argument.params?.[index];
    const arrowName = arrow?.type === "Identifier" ? arrow.name : arrow?.type === "AssignmentPattern" && arrow.left?.type === "Identifier" ? arrow.left.name : undefined;
    const methods = arrowName ? methodsFromTypeQuery(declaredType(declared), functions, imports, file) : undefined;
    if (arrowName && methods) seeds.set(arrowName, methods);
  });
  return seeds.size ? seeds : undefined;
}

function methodsFromTypeQuery(
  typeNode: Ast | undefined,
  functions: ReadonlyMap<string, FunctionNode>,
  imports: ReadonlyMap<string, string>,
  file: string,
): ReadonlyMap<string, MethodTarget> | undefined {
  if (!typeNode?.type) return undefined;
  if (typeNode.type === "TSTypeAnnotation" || typeNode.type === "TSParenthesizedType" || (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly")) return methodsFromTypeQuery(typeNode.typeAnnotation, functions, imports, file);
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && (typeNode.typeName.name === "Awaited" || typeNode.typeName.name === "Readonly") && typeNode.typeParameters?.params?.[0]) {
    return methodsFromTypeQuery(typeNode.typeParameters.params[0], functions, imports, file);
  }
  const query = typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "ReturnType" ? typeNode.typeParameters?.params?.[0] : undefined;
  const name = query?.type === "TSTypeQuery" && query.exprName?.type === "Identifier" ? query.exprName.name : undefined;
  const owner = moduleFacts(file);
  return name ? methodsOfNamedFunction(name, owner?.functions ?? functions, owner?.imports ?? imports, file, new Set(), owner?.constants) : undefined;
}

function methodsOfNamedFunction(
  name: string,
  functions: ReadonlyMap<string, FunctionNode>,
  imports: ReadonlyMap<string, string>,
  file: string,
  seen = new Set<string>(),
  constants?: ReadonlyMap<string, Ast>,
): ReadonlyMap<string, MethodTarget> | undefined {
  if (!name || seen.has(name)) return undefined;
  seen.add(name);
  const exportName = exportedImportName(imports, name);
  const imported = functions.get(name) ? undefined : moduleFacts(imports.get(name));
  const rebound = imported && !imported.functions.get(exportName) ? reexportedTarget(imported.file, exportName) : undefined;
  const target = functions.get(name) ?? imported?.functions.get(exportName) ?? rebound?.fn;
  if (!target) return undefined;
  const owner = rebound ?? imported ?? { functions, constants: constants ?? new Map<string, Ast>(), imports, file };
  const locals = localFunctionsOf(target);
  const direct = methodsOfReturn(target, locals);
  if (!direct) {
    const callee = soleReturnCallee(target);
    return callee ? methodsOfNamedFunction(callee, owner.functions, owner.imports, owner.file, seen, owner.constants) : undefined;
  }
  const enclosingMethods = enclosingCallMethods(target, owner.functions, owner.constants, owner.imports, owner.file);
  const resolved = new Map<string, MethodTarget>();
  for (const [method, fn] of direct) resolved.set(method, { fn, functions: owner.functions, constants: owner.constants, imports: owner.imports, file: owner.file, locals, enclosingMethods });
  return resolved;
}

function methodSeedMap(siblings: ReadonlyMap<string, MethodTarget> | undefined, enclosing: ReadonlyMap<string, ReadonlyMap<string, MethodTarget>> | undefined) {
  if (!siblings && !enclosing?.size) return undefined;
  const seeds = new Map(enclosing ?? []);
  if (siblings) seeds.set("this", siblings);
  return seeds;
}

const enclosingCalls = new WeakSet<FunctionNode>();

function enclosingCallMethods(
  fn: FunctionNode,
  functions: ReadonlyMap<string, FunctionNode>,
  constants: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
) {
  if (enclosingCalls.has(fn)) return undefined;
  enclosingCalls.add(fn);
  try {
    const body = fn.body as Ast;
    if (body.type !== "BlockStatement") return undefined;
    const found = new Map<string, ReadonlyMap<string, MethodTarget>>();
    for (const statement of statementsOf(body)) {
      if (statement.type !== "VariableDeclaration") continue;
      for (const declarator of statement.declarations ?? []) {
        if (declarator.id?.type !== "Identifier" || !declarator.id.name || !declarator.init) continue;
        const methods = methodsFromCall(declarator.init, functions, constants, imports, file);
        if (methods) found.set(declarator.id.name, methods);
      }
    }
    return found.size ? found : undefined;
  } finally {
    enclosingCalls.delete(fn);
  }
}

function soleReturnCallee(fn: FunctionNode): string | undefined {
  const body = fn.body as Ast;
  const names: string[] = [];
  let invalid = false;
  const take = (expr: Ast | undefined) => {
    const value = expr ? unwrap(expr) : undefined;
    const called = value?.type === "AwaitExpression" ? unwrap(value.argument ?? {}) : value;
    if (called?.type === "CallExpression" && called.callee?.type === "Identifier" && called.callee.name) names.push(called.callee.name);
    else invalid = true;
  };
  if (body.type !== "BlockStatement") take(body);
  else {
    const walk = (node: unknown) => {
      if (invalid || !node || typeof node !== "object") return;
      const current = node as Ast;
      if (current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression" || current.type === "ObjectMethod") return;
      if (current.type === "ReturnStatement") {
        take(current.argument);
        return;
      }
      for (const child of Object.values(current)) {
        if (Array.isArray(child)) child.forEach(walk);
        else walk(child);
      }
    };
    walk(body);
  }
  return !invalid && names.length === 1 ? names[0] : undefined;
}

function methodsFromCall(expr: Ast, functions: ReadonlyMap<string, FunctionNode>, constants: ReadonlyMap<string, Ast>, imports: ReadonlyMap<string, string>, file: string) {
  const value = unwrap(expr);
  const called = value.type === "AwaitExpression" ? unwrap(value.argument ?? {}) : value;
  if (called.type !== "CallExpression" || called.callee?.type !== "Identifier" || !called.callee.name) return undefined;
  return methodsOfNamedFunction(called.callee.name, functions, imports, file, new Set(), constants);
}

function localFunctionsOf(fn: FunctionNode) {
  const found = new Map<string, FunctionNode>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression" || current.type === "ObjectMethod") return;
    if (current.type === "VariableDeclarator" && current.id?.type === "Identifier" && current.id.name && isFunction(current.init)) found.set(current.id.name, current.init as FunctionNode);
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach(item => visit(item));
      else visit(child);
    }
  };
  visit(fn.body);
  return found.size ? found : undefined;
}

function methodsOfReturn(fn: FunctionNode, locals?: ReadonlyMap<string, FunctionNode>) {
  const body = fn.body as Ast;
  const objects: Ast[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression" || current.type === "ObjectMethod") return;
    if (current.type === "ReturnStatement") {
      const value = current.argument ? unwrap(current.argument) : undefined;
      if (value?.type === "ObjectExpression") objects.push(value);
      else objects.push({ type: "Invalid" });
      return;
    }
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach(walk);
      else walk(child);
    }
  };
  if (body.type === "ObjectExpression") objects.push(body);
  else walk(body);
  if (objects.length !== 1 || objects[0]?.type !== "ObjectExpression") return undefined;
  const methods = new Map<string, FunctionNode>();
  for (const property of objects[0].properties ?? []) {
    if (property.type === "ObjectMethod" && !property.computed && !property.generator && property.kind !== "get" && property.kind !== "set" && property.key?.type === "Identifier" && property.key.name && property.body) {
      methods.set(property.key.name, property as FunctionNode);
      continue;
    }
    const value = property.type === "ObjectProperty" && !property.computed && property.value ? unwrap(property.value) : undefined;
    if (value && (value.type === "FunctionExpression" || value.type === "ArrowFunctionExpression") && property.key?.type === "Identifier" && property.key.name) {
      methods.set(property.key.name, value as FunctionNode);
      continue;
    }
    if (property.type === "ObjectProperty" && property.shorthand && property.key?.type === "Identifier" && property.key.name && locals?.has(property.key.name)) {
      methods.set(property.key.name, locals.get(property.key.name) as FunctionNode);
    }
  }
  return methods.size ? methods : undefined;
}

function declaredReturnSchema(fn: FunctionNode, file: string) {
  const annotation = explicitReturnType(fn);
  const schema = annotation ? annotationSchema(annotation, file, new Set()) : undefined;
  return schema?.type || schema?.oneOf ? schema : undefined;
}

function nonNullCallSchema(expr: Ast, functions: ReadonlyMap<string, FunctionNode> | undefined, imports: ReadonlyMap<string, string>, file: string) {
  const value = unwrap(expr);
  const called = value.type === "AwaitExpression" ? unwrap(value.argument ?? {}) : value;
  if (!functions || called.type !== "CallExpression" || called.callee?.type !== "Identifier" || !called.callee.name) return undefined;
  const imported = functions.get(called.callee.name) ? undefined : moduleFacts(imports.get(called.callee.name));
  const target = functions.get(called.callee.name) ?? imported?.functions.get(exportedImportName(imports, called.callee.name));
  const annotation = target ? dropNullishType(explicitReturnType(target)) : undefined;
  const schema = annotation ? annotationSchema(annotation, imported?.file ?? file, new Set()) : undefined;
  return schema?.type || schema?.oneOf ? schema : undefined;
}

function dropNullishType(typeNode: Ast | undefined): Ast | undefined {
  if (!typeNode) return undefined;
  if (typeNode.type === "TSTypeAnnotation" || typeNode.type === "TSParenthesizedType") return dropNullishType(typeNode.typeAnnotation);
  if (typeNode.type === "TSUndefinedKeyword" || typeNode.type === "TSNullKeyword" || (typeNode.type === "TSLiteralType" && typeNode.literal?.type === "NullLiteral")) return undefined;
  if (typeNode.type !== "TSUnionType") return typeNode;
  const types = (typeNode.types ?? []).flatMap((part) => {
    const kept = dropNullishType(part);
    return kept ? [kept] : [];
  });
  if (!types.length) return undefined;
  return types.length === 1 ? types[0] : { ...typeNode, types };
}

function stripNullish(schema: DetailSchema): DetailSchema | undefined {
  if (schema.type === "undefined" || schema.type === "null") return undefined;
  if (!Array.isArray(schema.oneOf)) return schema.type || schema.oneOf ? schema : undefined;
  const parts = schema.oneOf.flatMap((item) => {
    const stripped = stripNullish(item as DetailSchema);
    return stripped ? [stripped] : [];
  });
  if (!parts.length) return undefined;
  return parts.length === 1 ? parts[0] : { oneOf: parts };
}

function combineSchemas(schemas: DetailSchema[]): DetailSchema {
  if (schemas.length === 1) return schemas[0] ?? {};
  if (schemas.every((schema) => schema.type === "string") && schemas.some((schema) => schema.const === undefined)) return { type: "string" };
  if (schemas.every((schema) => schema.type === "boolean") && schemas.some((schema) => schema.const === undefined)) return { type: "boolean" };
  if (schemas.every((schema) => schema.type === "number" || schema.type === "integer") && schemas.some((schema) => schema.const === undefined)) {
    return { type: schemas.every((schema) => schema.type === "integer") ? "integer" : "number" };
  }
  return { oneOf: schemas };
}

function mergeDeclared(body: DetailSchema | undefined, declared: DetailSchema | undefined): DetailSchema | undefined {
  if (!body) return declared;
  if (!declared) return body;
  if (body.type && body.type === declared.type && body.const === undefined && !body.enum && !body.format && (declared.enum || declared.format || declared.const !== undefined)) return declared;
  if (Array.isArray(body.oneOf)) return { ...body, oneOf: body.oneOf.map((item) => mergeDeclared(item as DetailSchema, declared) ?? item) };
  if (Object.keys(body).length === 0 && (declared.type || declared.oneOf)) return declared;
  if (body.type === "object" && body.properties && Array.isArray(declared.oneOf)) {
    const keys = Object.keys(body.properties as object);
    const matched = (declared.oneOf as DetailSchema[]).filter((branch) => branch.type === "object" && branch.properties && keys.every((key) => Object.hasOwn(branch.properties as object, key)));
    if (matched.length === 1 && matched[0]) return mergeDeclared(body, matched[0]) ?? body;
  }
  if (body.type === "array" && declared.type === "array" && !Array.isArray(body.prefixItems) && body.items && declared.items) {
    const items = mergeDeclared(body.items as DetailSchema, declared.items as DetailSchema);
    return items ? { ...body, items } : body;
  }
  if (body.type !== "object" || declared.type !== "object" || !body.properties || !declared.properties) return body;
  const properties = { ...(body.properties as Record<string, DetailSchema>) };
  const declaredProperties = declared.properties as Record<string, DetailSchema>;
  for (const [key, value] of Object.entries(properties)) {
    const next = declaredProperties[key] ? mergeDeclared(value, declaredProperties[key]) : undefined;
    if (next) properties[key] = next;
  }
  return { ...body, properties };
}

function returnedSchema(
  fn: FunctionNode,
  functions: ReadonlyMap<string, FunctionNode>,
  constants: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  seen: Set<FunctionNode>,
  callbacks?: ReadonlyMap<string, DetailSchema>,
  seeds?: ReadonlyMap<string, DetailSchema>,
  closure?: ReadonlyMap<string, DetailSchema>,
  methodSeeds?: ReadonlyMap<string, ReadonlyMap<string, MethodTarget>>,
  localFunctions?: ReadonlyMap<string, FunctionNode>,
) {
  const body = fn.body as Ast;
  const declared = declaredReturnSchema(fn, file);
  if (body.type === "BlockStatement" && declared && !alwaysReturns(body)) return declared;
  const previousOwner = activeOwner;
  const previousSchemas = activeLocalSchemas;
  const previousMethods = activeLocalMethods;
  const previousFunctions = activeLocalFunctions;
  const previousMapValues = activeMapValues;
  const previousCallbacks = activeCallbacks;
  const previousNarrowed = activeNarrowed;
  const previousConsts = activeConsts;
  const previousParameterTypes = activeParameterTypes;
  const previousLocalTypes = activeLocalTypes;
  activeOwner = "";
  activeLocalTypes = new Map();
  activeLocalSchemas = new Map(closure);
  activeLocalMethods = new Map(methodSeeds);
  activeLocalFunctions = new Map(localFunctions);
  activeMapValues = new Map(previousMapValues);
  activeCallbacks = callbacks;
  activeNarrowed = undefined;
  activeConsts = new Set();
  const { narrowedAt, includedAt, discriminantAt } = guardsFor(body);
  try {
  const locals = parameterTypes(fn, file);
  activeParameterTypes = locals;
  for (const [name, type] of locals) {
    const resolved = annotationSchema(type.node, type.file, new Set());
    if (resolved?.type || resolved?.oneOf) activeLocalSchemas?.set(name, resolved);
  }
  for (const [name, schema] of seeds ?? []) {
    if (schema.type || schema.oneOf) activeLocalSchemas?.set(name, schema);
  }
  if (body.type === "BlockStatement") {
    for (const [name, type] of bindingTypes(body, functions, constants, imports, file, seen)) {
      if (!locals.has(name)) locals.set(name, type);
    }
  }
  if (body.type !== "BlockStatement") return mergeDeclared(jsonValueSchema(body, functions, constants, new Map(), imports, file, seen, locals), declared);
  const found: DetailSchema[] = [];
  let undeclared = false;
  let returnedMap: DetailSchema | undefined;
  let returnedMapStable = true;
  let sawReturn = false;
  const walk = (node: unknown) => {
    if (undeclared || !node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression") return;
    if (current.type === "ReturnStatement") {
      const saved = activeNarrowed;
      const savedIncluded = activeIncludedKeys;
      const savedDiscriminants = activeDiscriminants;
      activeNarrowed = narrowedAt.get(current);
      activeIncludedKeys = includedAt.get(current);
      activeDiscriminants = discriminantAt.get(current);
      const schema = current.argument ? jsonValueSchema(current.argument, functions, constants, new Map(), imports, file, seen, locals) : undefined;
      activeNarrowed = saved;
      activeIncludedKeys = savedIncluded;
      activeDiscriminants = savedDiscriminants;
      const absent = schema ?? absentValue(current.argument);
      sawReturn = true;
      const returned = current.argument ? unwrap(current.argument) : undefined;
      const mapped = returned?.type === "Identifier" && returned.name ? activeMapValues?.get(returned.name) : undefined;
      if (!mapped || (returnedMap && JSON.stringify(returnedMap) !== JSON.stringify(mapped))) returnedMapStable = false;
      else returnedMap = mapped;
      if (!absent) undeclared = true;
      else found.push(absent);
      return;
    }
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach(walk);
      else walk(child);
    }
  };
  walk(body);
  if (sawReturn && returnedMapStable && returnedMap) mapReturnValues.set(fn, returnedMap);
  if (undeclared || !found.length) return declared;
  const unique = [...new Map(found.map((schema) => [JSON.stringify(schema), schema])).values()];
  return mergeDeclared(combineSchemas(unique), declared);
  } finally {
    activeOwner = previousOwner;
    activeLocalSchemas = previousSchemas;
    activeLocalMethods = previousMethods;
    activeLocalFunctions = previousFunctions;
    activeMapValues = previousMapValues;
    activeCallbacks = previousCallbacks;
    activeNarrowed = previousNarrowed;
    activeConsts = previousConsts;
    activeParameterTypes = previousParameterTypes;
    activeLocalTypes = previousLocalTypes;
  }
}

function narrowedClosure() {
  if (!activeLocalSchemas) return undefined;
  const copy = new Map<string, DetailSchema>();
  for (const [name, schema] of activeLocalSchemas) {
    const narrowed = activeNarrowed?.has(name) && nullishStable(name) ? stripNullish(schema) ?? schema : schema;
    const included = applyDiscriminant(name, applyIncluded(name, narrowed));
    if (included) copy.set(name, included);
  }
  return copy;
}

function nullishStable(name: string) {
  return Boolean(activeConsts?.has(name) || activeParameterTypes?.has(name));
}

function localSchema(name: string | undefined) {
  if (!name) return undefined;
  const known = applyDiscriminant(name, applyIncluded(name, activeLocalSchemas?.get(name)));
  if (!known) return undefined;
  if (!activeNarrowed?.has(name) || !nullishStable(name)) return known;
  return stripNullish(known) ?? known;
}

function narrowedReturns(node: Ast, inherited: ReadonlySet<string>, returns: Map<Ast, ReadonlySet<string>>) {
  const seen = new WeakSet<object>();
  const visit = (current: Ast, names: ReadonlySet<string>) => {
    if (seen.has(current)) return;
    seen.add(current);
    if (current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression") return;
    if (current.type === "BlockStatement") {
      const local = new Set(names);
      for (const statement of statementsOf(current)) {
        visit(statement, local);
        for (const guarded of nullThrowGuard(statement)) local.add(guarded);
      }
      return;
    }
    if (current.type === "IfStatement") {
      const next = new Set(names);
      for (const name of truthyNames(current.test)) next.add(name);
      if (current.consequent) visit(current.consequent, next);
      if (current.alternate) visit(current.alternate, names);
      return;
    }
    if (current.type === "ReturnStatement") returns.set(current, names);
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach((item) => { if (item && typeof item === "object") visit(item as Ast, names); });
      else if (child && typeof child === "object") visit(child as Ast, names);
    }
  };
  visit(node, inherited);
}

function truthyNames(test: Ast | undefined): string[] {
  const value = test ? unwrap(test) : undefined;
  if (!value) return [];
  if (value.type === "Identifier" && value.name && value.name !== "undefined") return [value.name];
  if (value.type === "LogicalExpression" && value.operator === "&&" && value.left && value.right) return [...truthyNames(value.left), ...truthyNames(value.right)];
  if (value.type !== "BinaryExpression" || (value.operator !== "!=" && value.operator !== "!==") || !value.left || !value.right) return [];
  const left = unwrap(value.left);
  const right = unwrap(value.right);
  const name = left.type === "Identifier" ? left.name : right.type === "Identifier" ? right.name : undefined;
  const other = left.type === "Identifier" ? right : left;
  if (!name || name === "undefined") return [];
  if (other.type === "NullLiteral" || (other.type === "Identifier" && other.name === "undefined")) return [name];
  return [];
}

function nullThrowGuard(statement: Ast) {
  if (statement.type !== "IfStatement" || statement.alternate || (!alwaysThrows(statement.consequent) && !alwaysReturns(statement.consequent ?? { type: "EmptyStatement" }))) return [];
  const names = negatedIdentifiers(statement.test);
  if (names.length) return names;
  const test = statement.test ? unwrap(statement.test) : undefined;
  if (test?.type !== "BinaryExpression" || (test.operator !== "==" && test.operator !== "===")) return [];
  const left = test.left ? unwrap(test.left) : undefined;
  const right = test.right ? unwrap(test.right) : undefined;
  const name = left?.type === "Identifier" ? left.name : right?.type === "Identifier" ? right.name : undefined;
  const other = left?.type === "Identifier" ? right : left;
  if (!name || name === "undefined") return [];
  if (other?.type === "NullLiteral" || (other?.type === "Identifier" && other.name === "undefined")) return [name];
  return [];
}

function chainRoot(expr: Ast | undefined): string | undefined {
  const value = expr ? unwrap(expr) : undefined;
  if (!value) return undefined;
  if (value.type === "Identifier") return value.name;
  if ((value.type === "MemberExpression" || value.type === "OptionalMemberExpression") && !value.computed && value.object) return chainRoot(value.object);
  return undefined;
}

function negatedIdentifiers(test: Ast | undefined): string[] {
  const value = test ? unwrap(test) : undefined;
  if (!value) return [];
  if (value.type === "UnaryExpression" && value.operator === "!" && value.argument) {
    const root = chainRoot(unwrap(value.argument));
    if (root && root !== "undefined") return [root];
  }
  if (value.type === "LogicalExpression" && value.operator === "||" && value.left && value.right) return [...negatedIdentifiers(value.left), ...negatedIdentifiers(value.right)];
  return [];
}

function alwaysThrows(node: Ast | undefined): boolean {
  if (!node) return false;
  if (node.type === "ThrowStatement") return true;
  if (node.type === "ExpressionStatement" && node.expression?.type === "CallExpression" && node.expression.callee?.type === "MemberExpression" && !node.expression.callee.computed && node.expression.callee.object?.type === "Identifier" && node.expression.callee.object.name === "ctx" && node.expression.callee.property?.name === "fail") return true;
  if (node.type !== "BlockStatement" || !statementsOf(node).length) return false;
  const last = statementsOf(node).at(-1);
  if (!alwaysThrows(last)) return false;
  return statementsOf(node).slice(0, -1).every((statement) => statement.type === "VariableDeclaration" || statement.type === "ExpressionStatement" || statement.type === "EmptyStatement" || statement.type === "FunctionDeclaration");
}

type LocalType = { node: Ast; file: string };

function parameterTypes(fn: FunctionNode, file: string) {
  const types = new Map<string, LocalType>();
  for (const param of fn.params as Ast[]) {
    const node = param.type === "AssignmentPattern" ? param.left : param;
    const annotation = declaredType(node);
    if (node?.type === "Identifier" && node.name && annotation) types.set(node.name, { node: annotation, file });
  }
  return types;
}

function initializerSchema(
  expr: Ast,
  constants: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  functions: ReadonlyMap<string, FunctionNode>,
  seen: Set<FunctionNode>,
) {
  const value = unwrap(expr);
  const called = value.type === "AwaitExpression" && value.argument ? unwrap(value.argument) : value;
  if (called.type === "CallExpression" && called.callee?.type === "Identifier") {
    const schema = jsonValueSchema(expr, functions, constants, new Map(), imports, file, seen);
    if (schema?.type || schema?.oneOf) return schema;
  }
  return valueSchema(expr, new Map(), constants, new Map(), imports, file, new Map(), functions, seen);
}

function bindingTypes(node: Ast, functions: ReadonlyMap<string, FunctionNode>, constants: ReadonlyMap<string, Ast>, imports: ReadonlyMap<string, string>, file: string, seen: Set<FunctionNode> = new Set()) {
  const types = new Map<string, LocalType>();
  const visited = new WeakSet<object>();
  const visit = (current: unknown, kind?: string) => {
    if (!current || typeof current !== "object" || visited.has(current)) return;
    visited.add(current);
    const ast = current as Ast;
    if (ast.type === "FunctionDeclaration" || ast.type === "FunctionExpression" || ast.type === "ArrowFunctionExpression") return;
    if (ast.type === "VariableDeclaration") {
      if (ast.kind === "const" && activeConsts) {
        for (const declarator of ast.declarations ?? []) rememberConst(declarator.id);
      }
      for (const declarator of ast.declarations ?? []) visit(declarator, ast.kind);
      return;
    }
    if (ast.type === "VariableDeclarator" && ast.id?.type === "Identifier" && ast.id.name) {
      const explicit = declaredType(ast.id);
      const annotation = explicit ? { node: explicit, file } : returnTypeOfInitializer(ast.init, functions, imports, file);
      if (annotation) {
        types.set(ast.id.name, annotation);
        activeLocalTypes?.set(ast.id.name, annotation);
        if (activeLocalSchemas) {
          const resolved = annotationSchema(annotation.node, annotation.file, new Set());
          if (resolved?.type || resolved?.oneOf) activeLocalSchemas.set(ast.id.name, resolved);
          else if (ast.init) {
            const schema = initializerSchema(ast.init, constants, imports, file, functions, seen);
            const stored = kind === "let" || kind === "var" ? withoutConst(schema) : schema;
            if (stored.type || stored.oneOf) activeLocalSchemas.set(ast.id.name, stored);
          }
        }
      } else if (ast.init && activeLocalSchemas) {
        const schema = initializerSchema(ast.init, constants, imports, file, functions, seen);
        const stored = kind === "let" || kind === "var" ? withoutConst(schema) : schema;
        if (stored.type || stored.oneOf) activeLocalSchemas.set(ast.id.name, stored);
      }
      if (ast.init && activeLocalMethods) {
        const methods = methodsFromCall(ast.init, functions, constants, imports, file);
        if (methods) activeLocalMethods.set(ast.id.name, methods);
      }
      const localFn = ast.init ? unwrap(ast.init) : undefined;
      if (localFn && (localFn.type === "ArrowFunctionExpression" || localFn.type === "FunctionExpression") && activeLocalFunctions) {
        activeLocalFunctions.set(ast.id.name, localFn as FunctionNode);
      }
      const mappedValue = ast.init ? mapValueSchema(ast.init, constants, imports, file, functions, seen) ?? mapValueFromCall(ast.init, functions, imports, file) : undefined;
      if (mappedValue && activeMapValues) activeMapValues.set(ast.id.name, mappedValue);
    }
    if (ast.type === "VariableDeclarator" && ast.id?.type === "ObjectPattern" && activeLocalSchemas && activeParsedProperties && activeOwner) {
      const parsed = parseCall(ast.init);
      const parameter = parsed ? parameterFrom(parsed.arguments ?? [], imports, file) : undefined;
      if (parameter) {
        for (const property of ast.id.properties ?? []) {
          const name = property.type === "ObjectProperty" && property.key?.type === "Identifier" ? property.key.name : property.type === "ObjectProperty" && property.value?.type === "Identifier" ? property.value.name : undefined;
          const schema = name ? activeParsedProperties.get(`${activeOwner}:${parameter.key}.${name}`) : undefined;
          if (name && schema && (schema.type || schema.oneOf)) activeLocalSchemas.set(name, schema);
        }
      }
    }
    if (ast.type === "VariableDeclarator" && ast.id?.type === "ObjectPattern" && ast.init && activeLocalSchemas && !parseCall(ast.init)) {
      const schema = valueSchema(ast.init, new Map(), constants, new Map(), imports, file, new Map(), functions, seen);
      if (schema.type === "object" && schema.properties && typeof schema.properties === "object") bindObjectPattern(ast.id, schema, activeLocalSchemas);
    }
    if (ast.type === "VariableDeclarator" && ast.id?.type === "ArrayPattern" && ast.init && activeLocalSchemas) {
      const schema = valueSchema(ast.init, new Map(), constants, new Map(), imports, file, new Map(), functions, seen);
      const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems as DetailSchema[] : undefined;
      const received = prefix ? undefined : arrayReceiver(schema);
      const items = received ? itemSchema(received) : undefined;
      if (prefix || items) {
        (ast.id.elements ?? []).forEach((element, index) => {
          const target = element?.type === "AssignmentPattern" ? element.left : element;
          if (target?.type !== "Identifier" || !target.name) return;
          const item = prefix ? prefix[index] : items;
          if (!item || (!item.type && !item.oneOf)) return;
          const minimum = typeof (received ?? schema).minItems === "number" ? (received ?? schema).minItems as number : 0;
          const definite = Boolean(prefix) || index < minimum;
          activeLocalSchemas?.set(target.name, definite ? item : { oneOf: [item, { type: "undefined" }] });
        });
      }
    }
    if (ast.type === "CallExpression" && ast.callee?.type === "MemberExpression" && !ast.callee.computed && ast.callee.property?.name === "push" && ast.callee.object?.type === "Identifier" && ast.callee.object.name && activeLocalSchemas) {
      const name = ast.callee.object.name;
      const current = activeLocalSchemas.get(name);
      const argument = ast.arguments?.[0];
      const item = current?.type === "array" && argument ? valueSchema(argument, new Map(), constants, new Map(), imports, file, new Map(), functions, seen) : undefined;
      if (current?.type === "array" && (current.maxItems === 0 || item?.type || item?.oneOf)) {
        const previous = current.maxItems === 0 ? undefined : itemSchema(current);
        const next = item?.type || item?.oneOf ? previous && JSON.stringify(previous) !== JSON.stringify(item) ? { oneOf: [previous, item] } : item : previous ?? {};
        activeLocalSchemas.set(name, { type: "array", items: next, minItems: 0 });
      }
    }
    for (const child of Object.values(ast)) {
      if (Array.isArray(child)) child.forEach(item => visit(item));
      else visit(child);
    }
  };
  visit(node);
  return types;
}

function rememberConst(id: Ast | undefined) {
  if (id?.type === "Identifier" && id.name) activeConsts?.add(id.name);
  if (id?.type === "ArrayPattern") for (const element of id.elements ?? []) rememberConst(element);
  if (id?.type === "AssignmentPattern") rememberConst(id.left);
}

function declaredType(node: Ast | undefined) {
  const annotation = node?.typeAnnotation?.type === "TSTypeAnnotation" ? node.typeAnnotation.typeAnnotation : node?.typeAnnotation;
  if (!annotation?.type || annotation.type === "TSAnyKeyword" || annotation.type === "TSUnknownKeyword") return undefined;
  return annotation;
}

function returnTypeOfInitializer(expr: Ast | undefined, functions: ReadonlyMap<string, FunctionNode>, imports: ReadonlyMap<string, string>, file: string): LocalType | undefined {
  const returned = expr ? callReturnNode(expr, functions, imports, file, new Map()) : undefined;
  return returned;
}

function explicitReturnType(fn: FunctionNode) {
  const annotation = declaredType({ typeAnnotation: (fn as Ast).returnType });
  if (!annotation) return undefined;
  if (annotation.type === "TSTypeReference" && annotation.typeName?.type === "Identifier" && annotation.typeName.name === "Promise") {
    return declaredType({ typeAnnotation: annotation.typeParameters?.params?.[0] });
  }
  return annotation;
}

function typePropertySchema(typeNode: Ast | undefined, property: string, file: string, seen: Set<string>): DetailSchema | undefined {
  if (!typeNode) return undefined;
  if (typeNode.type === "TSTypeAnnotation" || typeNode.type === "TSParenthesizedType" || (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly")) {
    return typePropertySchema(typeNode.typeAnnotation, property, file, seen);
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "Readonly" && typeNode.typeParameters?.params?.[0]) {
    return typePropertySchema(typeNode.typeParameters.params[0], property, file, seen);
  }
  if (typeNode.type === "TSIntersectionType") {
    for (const member of typeNode.types ?? []) {
      const found = typePropertySchema(member, property, file, seen);
      if (found) return found;
    }
    return undefined;
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name && !seen.has(typeNode.typeName.name)) {
    const next = new Set(seen);
    next.add(typeNode.typeName.name);
    const local = aliasType(file, typeNode.typeName.name);
    if (local) return typePropertySchema(local, property, file, next);
    const imported = importedClassFile(file, typeNode.typeName.name);
    const target = imported ? aliasType(imported, typeNode.typeName.name) : undefined;
    if (imported && target) return typePropertySchema(target, property, imported, next);
    return undefined;
  }
  if (typeNode.type !== "TSTypeLiteral") return undefined;
  const member = (typeNode.members ?? []).find((item) => item.type === "TSPropertySignature" && !item.computed && item.key?.type === "Identifier" && item.key.name === property);
  return member ? annotationSchema(member.typeAnnotation, file, seen) : undefined;
}

function alwaysReturns(node: Ast): boolean {
  if (node.type === "ReturnStatement") return true;
  if (node.type === "BlockStatement") {
    for (const statement of statementsOf(node)) {
      if (statement.type === "ReturnStatement") return true;
      if (statement.type === "TryStatement" && statement.block && alwaysReturns(statement.block)) return true;
      if (statement.type === "IfStatement" && statement.consequent && statement.alternate && alwaysReturns(statement.consequent) && alwaysReturns(statement.alternate)) return true;
      if (statement.type === "BlockStatement" && alwaysReturns(statement)) return true;
    }
  }
  return false;
}

const classFieldCache = new Map<string, Map<string, Map<string, DetailSchema>>>();
const classImportCache = new Map<string, Map<string, string>>();
const packageRoots: ReadonlyArray<readonly [string, URL]> = [
  ["@platform/", new URL("../../../../packages/platform/", import.meta.url)],
  ["@service/", new URL("../../../../packages/service/", import.meta.url)],
  ["@theme/", new URL("../../../../packages/theme-lite/", import.meta.url)],
  ["@sitenera/", new URL("../../src/", import.meta.url)],
];
const adminRoot = new URL("../../../admin/src/", import.meta.url);

function classFieldSchema(className: string, field: string, imports: ReadonlyMap<string, string>, file: string) {
  const own = readClassFields(file).get(className)?.get(field);
  if (own) return own;
  const imported = imports.get(className) ?? importedClassFile(file, className);
  if (!imported) return undefined;
  return readClassFields(exportedValueFile(imported, className) ?? imported).get(className)?.get(field);
}

function exportedValueFile(file: string, name: string, seen = new Set<string>()): string | undefined {
  const key = `${file}#${name}`;
  if (!file || seen.has(key)) return undefined;
  seen.add(key);
  if (readClassFields(file).has(name)) return file;
  const via = moduleFacts(file)?.exports.get(name);
  return via ? exportedValueFile(via.file, via.name, seen) ?? via.file : file;
}

function importedClassFile(file: string, name: string) {
  const cached = classImportCache.get(file);
  if (cached) return cached.get(name);
  const found = new Map<string, string>();
  if (file.endsWith(".ts")) {
    const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
    for (const node of tree.program.body) {
      if (node.type !== "ImportDeclaration" || typeof node.source.value !== "string") continue;
      const resolved = resolveSource(file, node.source.value);
      if (!resolved) continue;
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportSpecifier" && specifier.local.type === "Identifier") found.set(specifier.local.name, resolved);
      }
    }
  }
  classImportCache.set(file, found);
  return found.get(name);
}

function resolveSource(file: string, source: string) {
  if (source.startsWith(".")) return fileURLToPath(new URL(source, pathToFileURL(file)));
  const mapped = packageSourceUrl(source);
  return mapped ? fileURLToPath(mapped) : undefined;
}

function packageSourceUrl(specifier: string) {
  for (const [prefix, root] of packageRoots) {
    const bare = prefix.slice(0, -1);
    if (specifier !== bare && !specifier.startsWith(prefix)) continue;
    const relative = specifier.startsWith(prefix) ? specifier.slice(prefix.length) : "index.ts";
    const filename = /\.[cm]?[jt]sx?$/.test(relative) ? relative : `${relative}.ts`;
    return new URL(filename, root);
  }
  if (!specifier.startsWith("@admin/")) return undefined;
  const relative = specifier.slice("@admin/".length);
  const filename = /\.[cm]?[jt]sx?$/.test(relative) ? relative : `${relative}.ts`;
  return new URL(filename, adminRoot);
}

function readClassFields(file: string) {
  const cached = classFieldCache.get(file);
  if (cached) return cached;
  const classes = new Map<string, Map<string, DetailSchema>>();
  if (file.endsWith(".ts")) {
    const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
    for (const node of tree.program.body) {
      const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
      if (declaration.type !== "ClassDeclaration" || declaration.id?.type !== "Identifier" || !declaration.id.name) continue;
      const fields = new Map<string, DetailSchema>();
      const body = (declaration.body as { body?: { type?: string; computed?: boolean; key?: { type?: string; name?: string }; typeAnnotation?: { typeAnnotation?: Ast } }[] } | undefined)?.body ?? [];
      for (const item of body) {
        if ((item.type !== "ClassProperty" && item.type !== "ClassAccessorProperty") || item.computed || item.key?.type !== "Identifier" || !item.key.name) continue;
        const schema = annotationSchema(item.typeAnnotation?.typeAnnotation, file, new Set());
        if (schema) fields.set(item.key.name, schema);
      }
      classes.set(declaration.id.name, fields);
    }
  }
  classFieldCache.set(file, classes);
  return classes;
}

function intersectObjects(parts: readonly (DetailSchema | undefined)[]): DetailSchema | undefined {
  if (!parts.length || parts.some((part) => part?.type !== "object")) return undefined;
  const properties: Record<string, DetailSchema> = {};
  const required = new Set<string>();
  let closed = true;
  for (const part of parts) {
    if (!part || part.additionalProperties !== false) closed = false;
    const fields = part?.properties;
    if (!fields || typeof fields !== "object") continue;
    for (const [key, schema] of Object.entries(fields as Record<string, DetailSchema>)) {
      const previous = properties[key];
      properties[key] = previous && JSON.stringify(previous) !== JSON.stringify(schema) ? {} : schema;
    }
    if (Array.isArray(part?.required)) {
      for (const key of part.required) {
        if (typeof key === "string") required.add(key);
      }
    }
  }
  return {
    type: "object",
    ...(required.size ? { required: [...required] } : {}),
    properties,
    ...(closed ? { additionalProperties: false } : {}),
  };
}

function annotationSchema(typeNode: Ast | undefined, file: string, seen: Set<string>): DetailSchema | undefined {
  if (!typeNode?.type) return undefined;
  if (typeNode.type === "TSTypeAnnotation") return annotationSchema(typeNode.typeAnnotation, file, seen);
  if (typeNode.type === "TSNumberKeyword") return { type: "number" };
  if (typeNode.type === "TSStringKeyword") return { type: "string" };
  if (typeNode.type === "TSBooleanKeyword") return { type: "boolean" };
  if (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly") return annotationSchema(typeNode.typeAnnotation, file, seen);
  if (typeNode.type === "TSArrayType") return { type: "array", items: annotationSchema(typeNode.elementType, file, seen) ?? {} };
  if (typeNode.type === "TSUndefinedKeyword") return { type: "undefined" };
  if (typeNode.type === "TSUnionType") {
    const literals = (typeNode.types ?? []).flatMap((item) => item.type === "TSLiteralType" && item.literal?.type === "StringLiteral" && typeof item.literal.value === "string" ? [item.literal.value] : []);
    if (literals.length === (typeNode.types ?? []).length && literals.length) return { type: "string", enum: literals };
    const parts = (typeNode.types ?? []).map((part) => annotationSchema(part, file, seen));
    if (!parts.length || parts.some((part) => !part?.type && !part?.oneOf)) return undefined;
    const unique = [...new Map(parts.map((part) => [JSON.stringify(part), part])).values()];
    return unique.length === 1 ? unique[0] : { oneOf: unique };
  }
  if (typeNode.type === "TSParenthesizedType") return annotationSchema(typeNode.typeAnnotation, file, seen);
  if (typeNode.type === "TSNullKeyword") return { type: "null" };
  if (typeNode.type === "TSLiteralType" && typeNode.literal?.type === "TemplateLiteral") return { type: "string" };
  if (typeNode.type === "TSLiteralType" && typeNode.literal?.type === "StringLiteral" && typeof typeNode.literal.value === "string") return { type: "string", const: typeNode.literal.value };
  if (typeNode.type === "TSLiteralType" && typeNode.literal?.type === "NumericLiteral" && typeof typeNode.literal.value === "number") return { type: Number.isInteger(typeNode.literal.value) ? "integer" : "number", const: typeNode.literal.value };
  if (typeNode.type === "TSLiteralType" && typeNode.literal?.type === "BooleanLiteral" && typeof typeNode.literal.value === "boolean") return { type: "boolean", const: typeNode.literal.value };
  if (typeNode.type === "TSLiteralType" && typeNode.literal?.type === "NullLiteral") return { type: "null" };
  if (typeNode.type === "TSIntersectionType") return intersectObjects((typeNode.types ?? []).map((part) => annotationSchema(part, file, seen)));
  const queried = typeNode.type === "TSIndexedAccessType" && typeNode.indexType?.type === "TSNumberKeyword" ? typeNode.objectType?.type === "TSParenthesizedType" ? typeNode.objectType.typeAnnotation : typeNode.objectType : undefined;
  if (queried?.type === "TSTypeQuery" && queried.exprName?.type === "Identifier" && queried.exprName.name) {
    const values = constLiteralArray(file, queried.exprName.name);
    if (values?.kind === "string") return { type: "string", enum: values.values };
    if (values?.kind === "number") return { oneOf: values.values.map((item) => ({ type: Number.isInteger(item) ? "integer" : "number", const: item })) };
  }
  if (typeNode.type === "TSTypeLiteral") {
    const open = (typeNode.members ?? []).some((member) => member.type === "TSIndexSignature");
    const fields: { key: string; schema: DetailSchema; optional: boolean }[] = [];
    for (const member of typeNode.members ?? []) {
      if (member.type !== "TSPropertySignature" || member.computed || member.key?.type !== "Identifier" || !member.key.name) continue;
      fields.push({ key: member.key.name, optional: member.optional === true, schema: annotationSchema(member.typeAnnotation, file, seen) ?? {} });
    }
    const required = fields.filter((field) => !field.optional).map((field) => field.key);
    return {
      type: "object",
      ...(required.length ? { required } : {}),
      properties: Object.fromEntries(fields.map((field) => [field.key, field.schema])),
      ...(open ? {} : { additionalProperties: false }),
    };
  }
  if (typeNode.type === "TSImportType" && typeNode.argument?.type === "StringLiteral" && typeof typeNode.argument.value === "string" && typeNode.qualifier?.type === "Identifier" && typeNode.qualifier.name && !seen.has(typeNode.qualifier.name)) {
    const resolved = resolveSource(file, typeNode.argument.value);
    const target = resolved ? aliasType(resolved, typeNode.qualifier.name) : undefined;
    if (!resolved || !target) return undefined;
    const next = new Set(seen);
    next.add(typeNode.qualifier.name);
    return annotationSchema(target, resolved, next);
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "Record") {
    const [key, value] = typeNode.typeParameters?.params ?? [];
    return key?.type === "TSStringKeyword"
      ? { type: "object", additionalProperties: annotationSchema(value, file, seen) ?? {} }
      : { type: "object" };
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "Readonly" && typeNode.typeParameters?.params?.[0]) {
    return annotationSchema(typeNode.typeParameters.params[0], file, seen);
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name && !seen.has(typeNode.typeName.name)) {
    const next = new Set(seen);
    next.add(typeNode.typeName.name);
    const local = aliasType(file, typeNode.typeName.name);
    if (local) return annotationSchema(applyTypeArguments(local, aliasTypeParams(file, typeNode.typeName.name), typeNode.typeParameters?.params), file, next);
    const reexported = reexportedType(file, typeNode.typeName.name);
    if (reexported) return annotationSchema(applyTypeArguments(reexported.node, aliasTypeParams(reexported.file, typeNode.typeName.name), typeNode.typeParameters?.params), reexported.file, next);
    const imported = importedClassFile(file, typeNode.typeName.name);
    const importedType = imported ? aliasType(imported, typeNode.typeName.name) : undefined;
    if (imported && importedType) return annotationSchema(applyTypeArguments(importedType, aliasTypeParams(imported, typeNode.typeName.name), typeNode.typeParameters?.params), imported, next);
    const importedReexport = imported ? reexportedType(imported, typeNode.typeName.name) : undefined;
    if (importedReexport) return annotationSchema(applyTypeArguments(importedReexport.node, aliasTypeParams(importedReexport.file, typeNode.typeName.name), typeNode.typeParameters?.params), importedReexport.file, next);
  }
  return undefined;
}

function constLiteralArray(file: string, name: string): { kind: "string"; values: string[] } | { kind: "number"; values: number[] } | undefined {
  if (!file.endsWith(".ts")) return undefined;
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  for (const node of tree.program.body) {
    const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
    if (declaration.type !== "VariableDeclaration") continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type !== "Identifier" || declarator.id.name !== name || !declarator.init) continue;
      const init = unwrap(declarator.init as Ast);
      if (init.type !== "ArrayExpression") return undefined;
      const elements = init.elements ?? [];
      const strings = elements.flatMap((element) => element?.type === "StringLiteral" && typeof element.value === "string" ? [element.value] : []);
      if (strings.length === elements.length) return { kind: "string", values: strings };
      const numbers = elements.flatMap((element) => element?.type === "NumericLiteral" && typeof element.value === "number" ? [element.value] : []);
      if (numbers.length === elements.length) return { kind: "number", values: numbers };
      return undefined;
    }
  }
  return undefined;
}

function constStringArray(file: string, name: string) {
  const values = constLiteralArray(file, name);
  return values?.kind === "string" ? values.values : undefined;
}

const aliasCache = new Map<string, Map<string, Ast>>();
const aliasParamCache = new Map<string, Map<string, string[]>>();

function aliasType(file: string, name: string) {
  const cached = aliasCache.get(file);
  const aliases = cached ?? readAliases(file);
  return aliases.get(name);
}

const reexportTypeCache = new Map<string, { node: Ast; file: string } | undefined>();

function reexportedType(file: string, name: string, seen = new Set<string>()): { node: Ast; file: string } | undefined {
  const key = `${file}#${name}`;
  const top = seen.size === 0;
  if (top && reexportTypeCache.has(key)) return reexportTypeCache.get(key);
  const found = findReexportedType(file, name, seen);
  if (top) reexportTypeCache.set(key, found);
  return found;
}

function findReexportedType(file: string, name: string, seen: Set<string>): { node: Ast; file: string } | undefined {
  const key = `${file}#${name}`;
  if (seen.has(key) || !file.endsWith(".ts")) return undefined;
  seen.add(key);
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  for (const node of tree.program.body) {
    if (node.type !== "ExportNamedDeclaration" || typeof node.source?.value !== "string") continue;
    for (const specifier of node.specifiers ?? []) {
      if (specifier.type !== "ExportSpecifier") continue;
      const typeExport = node.exportKind === "type" || specifier.exportKind === "type";
      if (!typeExport) continue;
      const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value;
      if (exported !== name) continue;
      const local = specifier.local.type === "Identifier" ? specifier.local.name : name;
      const resolved = resolveSource(file, node.source.value);
      if (!resolved) return undefined;
      const alias = aliasType(resolved, local);
      if (alias) return { node: alias, file: resolved };
      return findReexportedType(resolved, local, seen);
    }
  }
  return undefined;
}

function readAliases(file: string) {
  const aliases = new Map<string, Ast>();
  const params = new Map<string, string[]>();
  if (file.endsWith(".ts")) {
    const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
    for (const node of tree.program.body) {
      const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
      if (declaration.type === "TSInterfaceDeclaration" && declaration.id?.type === "Identifier" && declaration.id.name && declaration.body?.body) {
        aliases.set(declaration.id.name, { type: "TSTypeLiteral", members: declaration.body.body } as Ast);
        params.set(declaration.id.name, (declaration.typeParameters?.params ?? []).flatMap((param) => typeof param.name === "string" ? [param.name] : []));
        continue;
      }
      if (declaration.type !== "TSTypeAliasDeclaration" || declaration.id?.type !== "Identifier" || !declaration.id.name || !declaration.typeAnnotation) continue;
      aliases.set(declaration.id.name, declaration.typeAnnotation as Ast);
      params.set(declaration.id.name, (declaration.typeParameters?.params ?? []).flatMap((param) => typeof param.name === "string" ? [param.name] : []));
    }
  }
  aliasCache.set(file, aliases);
  aliasParamCache.set(file, params);
  return aliases;
}

function aliasTypeParams(file: string, name: string) {
  if (!aliasParamCache.has(file)) aliasType(file, name);
  return aliasParamCache.get(file)?.get(name);
}

function applyTypeArguments(annotation: Ast, params: readonly string[] | undefined, args: readonly Ast[] | undefined) {
  if (!params?.length || !args?.length) return annotation;
  const bindings = new Map<string, Ast>();
  params.forEach((name, index) => {
    const argument = args[index];
    if (argument) bindings.set(name, argument);
  });
  return bindings.size ? substituteType(annotation, bindings) : annotation;
}

function substituteType(node: Ast, bindings: ReadonlyMap<string, Ast>, seen = new WeakSet<object>()): Ast {
  if (seen.has(node)) return node;
  seen.add(node);
  if (node.type === "TSTypeReference" && node.typeName?.type === "Identifier" && node.typeName.name && bindings.has(node.typeName.name) && !node.typeParameters?.params?.length) {
    return bindings.get(node.typeName.name) ?? node;
  }
  const copy: Record<string, unknown> = { ...node };
  for (const [key, value] of Object.entries(copy)) {
    if (key === "loc" || key === "start" || key === "end" || key === "range") continue;
    if (Array.isArray(value)) copy[key] = value.map((item) => item && typeof item === "object" ? substituteType(item as Ast, bindings, seen) : item);
    else if (value && typeof value === "object") copy[key] = substituteType(value as Ast, bindings, seen);
  }
  return copy as Ast;
}

function instantiatedReturn(fn: FunctionNode, args: readonly Ast[] | undefined, functions: ReadonlyMap<string, FunctionNode>, imports: ReadonlyMap<string, string>, file: string) {
  const names = new Set(((fn as Ast).typeParameters?.params ?? []).flatMap((param) => typeof param.name === "string" ? [param.name] : []));
  if (!names.size) return undefined;
  const bindings = new Map<string, Ast>();
  fn.params.forEach((param, index) => {
    const node = (param as Ast).type === "AssignmentPattern" ? (param as Ast).left : param as Ast;
    const annotation = declaredType(node);
    const argument = args?.[index] ? unwrap(args[index]) : undefined;
    const name = annotation && argument ? typeParamInFunctionReturn(annotation, names) : undefined;
    const actual = name && argument ? argumentReturnType(argument, functions, imports, file) : undefined;
    const stripped = actual ? dropNullishType(actual) : undefined;
    if (name && stripped && !bindings.has(name)) bindings.set(name, stripped);
  });
  if (!bindings.size) return undefined;
  const annotation = explicitReturnType(fn);
  const substituted = annotation ? substituteType(dropNullishType(annotation) ?? annotation, bindings) : undefined;
  const schema = substituted ? annotationSchema(substituted, file, new Set()) : undefined;
  return schema?.type || schema?.oneOf ? schema : undefined;
}

function typeParamInFunctionReturn(annotation: Ast, names: ReadonlySet<string>) {
  const type = annotation.type === "TSTypeAnnotation" ? annotation.typeAnnotation : annotation;
  if (!type || type.type !== "TSFunctionType") return undefined;
  const returned = type.typeAnnotation?.type === "TSTypeAnnotation" ? type.typeAnnotation.typeAnnotation : type.typeAnnotation ?? type.returnType;
  return referencedTypeParam(returned, names);
}

function referencedTypeParam(node: Ast | undefined, names: ReadonlySet<string>): string | undefined {
  if (!node?.type) return undefined;
  if (node.type === "TSTypeAnnotation" || node.type === "TSParenthesizedType") return referencedTypeParam(node.typeAnnotation, names);
  if (node.type === "TSTypeReference" && node.typeName?.type === "Identifier" && node.typeName.name && names.has(node.typeName.name) && !node.typeParameters?.params?.length) return node.typeName.name;
  if (node.type !== "TSUnionType") return undefined;
  const found = (node.types ?? []).flatMap((part) => {
    const name = referencedTypeParam(part, names);
    return name ? [name] : [];
  });
  return found.length === 1 ? found[0] : undefined;
}

function argumentReturnType(argument: Ast, functions: ReadonlyMap<string, FunctionNode>, imports: ReadonlyMap<string, string>, file: string) {
  if (argument.type === "Identifier" && argument.name) {
    const imported = functions.get(argument.name) ? undefined : moduleFacts(imports.get(argument.name));
    const target = functions.get(argument.name) ?? imported?.functions.get(exportedImportName(imports, argument.name));
    return target ? explicitReturnType(target) : undefined;
  }
  if (argument.type === "ArrowFunctionExpression" || argument.type === "FunctionExpression" || argument.type === "FunctionDeclaration") return explicitReturnType(argument as FunctionNode);
  return undefined;
}

function soleReturnExpression(body: Ast): Ast | undefined {
  if (body.type !== "BlockStatement") return body;
  const returned: Ast[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression" || current.type === "ObjectMethod") return;
    if (current.type === "ReturnStatement") {
      if (current.argument) returned.push(unwrap(current.argument));
      return;
    }
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach(walk);
      else walk(child);
    }
  };
  walk(body);
  return returned.length === 1 ? returned[0] : undefined;
}

function callReturnNode(expr: Ast, functions: ReadonlyMap<string, FunctionNode>, imports: ReadonlyMap<string, string>, file: string, locals: ReadonlyMap<string, LocalType>, seen = new Set<Ast>()): LocalType | undefined {
  const value = unwrap(expr);
  const called = value.type === "AwaitExpression" && value.argument ? unwrap(value.argument) : value;
  if (called.type !== "CallExpression" || seen.has(called)) return undefined;
  seen.add(called);
  if (called.callee?.type === "Identifier" && called.callee.name) {
    const exportName = exportedImportName(imports, called.callee.name);
    const imported = functions.get(called.callee.name) ? undefined : moduleFacts(imports.get(called.callee.name));
    const rebound = imported && !imported.functions.get(exportName) ? reexportedTarget(imported.file, exportName) : undefined;
    const target = functions.get(called.callee.name) ?? imported?.functions.get(exportName) ?? rebound?.fn;
    if ((target as Ast | undefined)?.typeParameters?.params?.length) return undefined;
    const ownerFile = rebound?.file ?? imported?.file ?? file;
    const annotation = target ? explicitReturnType(target) : undefined;
    if (annotation) return { node: annotation, file: ownerFile };
    const returned = target ? soleReturnExpression(target.body as Ast) : undefined;
    return returned && target ? receiverTypeNode(returned, rebound?.functions ?? imported?.functions ?? functions, rebound?.imports ?? imported?.imports ?? imports, ownerFile, parameterTypes(target, ownerFile), seen) : undefined;
  }
  if (called.callee?.type !== "MemberExpression" || called.callee.computed || called.callee.optional || called.callee.property?.type !== "Identifier" || !called.callee.property.name || !called.callee.object || called.typeParameters?.params?.length) return undefined;
  const receiver = receiverTypeNode(called.callee.object, functions, imports, file, locals, seen);
  const fromReceiver = receiver ? methodReturnNode(receiver.node, called.callee.property.name, receiver.file, new Set()) ?? capabilityReturn(receiver.node, called.callee.property.name) ?? methodFromReturnType(receiver.node, called.callee.property.name, functions, imports, receiver.file) : undefined;
  if (fromReceiver) return fromReceiver;
  return objectMethodReturn(called.callee.object, called.callee.property.name);
}

function methodFromReturnType(
  typeNode: Ast | undefined,
  method: string,
  functions: ReadonlyMap<string, FunctionNode>,
  imports: ReadonlyMap<string, string>,
  file: string,
  seen = new Set<string>(),
): LocalType | undefined {
  if (!typeNode?.type) return undefined;
  if (typeNode.type === "TSTypeAnnotation" || typeNode.type === "TSParenthesizedType" || (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly")) {
    return methodFromReturnType(typeNode.typeAnnotation, method, functions, imports, file, seen);
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && (typeNode.typeName.name === "Awaited" || typeNode.typeName.name === "Readonly" || typeNode.typeName.name === "Promise") && typeNode.typeParameters?.params?.[0]) {
    return methodFromReturnType(typeNode.typeParameters.params[0], method, functions, imports, file, seen);
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "ReturnType") {
    const target = methodsFromTypeQuery(typeNode, functions, imports, file)?.get(method);
    const annotation = target ? explicitReturnType(target.fn) : undefined;
    return annotation && target ? { node: annotation, file: target.file } : undefined;
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name && !seen.has(typeNode.typeName.name)) {
    const name = typeNode.typeName.name;
    seen.add(name);
    const local = aliasType(file, name);
    if (local) return methodFromReturnType(applyTypeArguments(local, aliasTypeParams(file, name), typeNode.typeParameters?.params), method, functions, imports, file, seen);
    const imported = importedClassFile(file, name);
    const target = imported ? aliasType(imported, name) : undefined;
    if (imported && target) return methodFromReturnType(applyTypeArguments(target, aliasTypeParams(imported, name), typeNode.typeParameters?.params), method, functions, imports, imported, seen);
  }
  if (typeNode.type === "TSIntersectionType") {
    for (const part of typeNode.types ?? []) {
      const found = methodFromReturnType(part, method, functions, imports, file, seen);
      if (found) return found;
    }
  }
  return undefined;
}

function receiverName(object: Ast | undefined): string | undefined {
  const value = object ? unwrap(object) : undefined;
  if (value?.type === "Identifier" && value.name) return value.name;
  if (value?.type === "ThisExpression") return "this";
  return undefined;
}

function objectMethodReturn(object: Ast, method: string): LocalType | undefined {
  const name = receiverName(object);
  if (!name) return undefined;
  const target = activeLocalMethods?.get(name)?.get(method);
  if (!target) return undefined;
  const annotation = explicitReturnType(target.fn);
  return annotation ? { node: annotation, file: target.file } : undefined;
}

function receiverTypeNode(expr: Ast, functions: ReadonlyMap<string, FunctionNode>, imports: ReadonlyMap<string, string>, file: string, locals: ReadonlyMap<string, LocalType>, seen: Set<Ast>): LocalType | undefined {
  const value = unwrap(expr);
  if (value.type === "Identifier" && value.name) {
    const local = locals.get(value.name) ?? activeLocalTypes?.get(value.name) ?? activeParameterTypes?.get(value.name);
    return local ? { node: local.node, file: local.file } : undefined;
  }
  if (value.type === "AwaitExpression" || value.type === "CallExpression") return callReturnNode(value, functions, imports, file, locals, seen);
  if ((value.type === "MemberExpression" || value.type === "OptionalMemberExpression") && !value.computed && value.property?.type === "Identifier" && value.property.name && value.object) {
    const object = receiverTypeNode(value.object, functions, imports, file, locals, seen);
    return object ? typePropertyNode(object.node, value.property.name, object.file, new Set()) : undefined;
  }
  return undefined;
}

function typePropertyNode(typeNode: Ast | undefined, property: string, file: string, seen: Set<string>): LocalType | undefined {
  if (!typeNode?.type) return undefined;
  if (typeNode.type === "TSTypeAnnotation" || typeNode.type === "TSParenthesizedType" || (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly")) return typePropertyNode(typeNode.typeAnnotation, property, file, seen);
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "Readonly" && typeNode.typeParameters?.params?.[0]) return typePropertyNode(typeNode.typeParameters.params[0], property, file, seen);
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name && !seen.has(typeNode.typeName.name)) {
    const next = new Set(seen);
    next.add(typeNode.typeName.name);
    const local = aliasType(file, typeNode.typeName.name);
    if (local) return typePropertyNode(applyTypeArguments(local, aliasTypeParams(file, typeNode.typeName.name), typeNode.typeParameters?.params), property, file, next);
    const reexported = reexportedType(file, typeNode.typeName.name);
    if (reexported) return typePropertyNode(applyTypeArguments(reexported.node, aliasTypeParams(reexported.file, typeNode.typeName.name), typeNode.typeParameters?.params), property, reexported.file, next);
    const imported = importedClassFile(file, typeNode.typeName.name);
    const importedType = imported ? aliasType(imported, typeNode.typeName.name) : undefined;
    if (imported && importedType) return typePropertyNode(applyTypeArguments(importedType, aliasTypeParams(imported, typeNode.typeName.name), typeNode.typeParameters?.params), property, imported, next);
    const importedReexport = imported ? reexportedType(imported, typeNode.typeName.name) : undefined;
    if (importedReexport) return typePropertyNode(applyTypeArguments(importedReexport.node, aliasTypeParams(importedReexport.file, typeNode.typeName.name), typeNode.typeParameters?.params), property, importedReexport.file, next);
    return undefined;
  }
  if (typeNode.type === "TSIntersectionType") {
    for (const part of typeNode.types ?? []) {
      const found = typePropertyNode(part, property, file, seen);
      if (found) return found;
    }
    return undefined;
  }
  if (typeNode.type !== "TSTypeLiteral") return undefined;
  const member = (typeNode.members ?? []).find((item) => item.type === "TSPropertySignature" && !item.computed && item.key?.type === "Identifier" && item.key.name === property);
  const node = member?.typeAnnotation?.type === "TSTypeAnnotation" ? member.typeAnnotation.typeAnnotation : member?.typeAnnotation;
  return node ? { node, file } : undefined;
}

function capabilityReturn(typeNode: Ast, method: string) {
  return isAppContext(typeNode) ? capabilityValues().get(method) : undefined;
}

function isAppContext(typeNode: Ast | undefined): boolean {
  if (!typeNode?.type) return false;
  if (typeNode.type === "TSTypeAnnotation" || typeNode.type === "TSParenthesizedType" || (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly")) return isAppContext(typeNode.typeAnnotation);
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "Readonly" && typeNode.typeParameters?.params?.[0]) return isAppContext(typeNode.typeParameters.params[0]);
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier" && typeNode.typeName.name === "AppContext") return true;
  if (typeNode.type === "TSIntersectionType") return (typeNode.types ?? []).some((part) => isAppContext(part));
  return false;
}

let capabilityCache: Map<string, LocalType> | undefined;

function capabilityValues() {
  if (capabilityCache) return capabilityCache;
  const found = new Map<string, LocalType>();
  const file = fileURLToPath(new URL("../../../../packages/service/app/capabilities.ts", import.meta.url));
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "CallExpression" && current.callee?.type === "Identifier" && current.callee.name === "defineCapability") {
      const name = current.arguments?.[0];
      const factory = current.arguments?.[1];
      if (name?.type === "StringLiteral" && typeof name.value === "string" && factory && (factory.type === "ArrowFunctionExpression" || factory.type === "FunctionExpression")) {
        const returned = factoryReturnNode(factory as FunctionNode, file);
        if (returned) found.set(name.value, returned);
      }
    }
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach(item => visit(item));
      else visit(child);
    }
  };
  visit(tree.program);
  capabilityCache = found;
  return found;
}

function factoryReturnNode(fn: FunctionNode, file: string): LocalType | undefined {
  const annotated = explicitReturnType(fn);
  if (annotated) return { node: annotated, file };
  let found: LocalType | undefined;
  const visit = (node: unknown) => {
    if (found || !node || typeof node !== "object") return;
    const current = node as Ast;
    if ((current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression") && current !== fn) return;
    if (current.type === "ReturnStatement" && current.argument) {
      const argument = unwrap(current.argument);
      const called = argument.type === "AwaitExpression" && argument.argument ? unwrap(argument.argument) : argument;
      if (called.type === "CallExpression" && called.callee?.type === "Identifier" && called.callee.name) found = importedFactoryReturn(fn.body as Ast, called.callee.name, file);
    }
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach(item => visit(item));
      else if (child && typeof child === "object") visit(child);
    }
  };
  visit(fn);
  return found;
}

function importedFactoryReturn(body: Ast, name: string, file: string): LocalType | undefined {
  let source: string | undefined;
  const visit = (node: unknown) => {
    if (source || !node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "VariableDeclarator" && current.id?.type === "ObjectPattern") {
      const binds = (current.id.properties ?? []).some((property) => property.type === "ObjectProperty" && property.key?.type === "Identifier" && property.key.name === name);
      const init = current.init ? unwrap(current.init) : undefined;
      const awaited = init?.type === "AwaitExpression" && init.argument ? unwrap(init.argument) : init;
      if (binds && awaited?.type === "CallExpression" && awaited.callee?.type === "Import" && awaited.arguments?.[0]?.type === "StringLiteral" && typeof awaited.arguments[0].value === "string") source = awaited.arguments[0].value;
    }
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach(item => visit(item));
      else visit(child);
    }
  };
  visit(body);
  if (!source) return undefined;
  const resolved = resolveSource(file, source);
  const target = resolved ? moduleFacts(resolved)?.functions.get(name) : undefined;
  const annotation = target ? explicitReturnType(target) : undefined;
  return annotation && resolved ? { node: annotation, file: resolved } : undefined;
}

function applyIncluded(name: string | undefined, schema: DetailSchema | undefined) {
  const keys = name ? activeIncludedKeys?.get(name) : undefined;
  if (!schema || !keys?.size) return schema;
  const branches = schemaBranches(schema).filter((branch) => branch.type === "object" && branch.properties && [...keys].every((key) => Object.hasOwn(branch.properties as object, key)));
  if (!branches.length) return schema;
  return branches.length === 1 ? branches[0] : { oneOf: branches };
}

function applyDiscriminant(name: string | undefined, schema: DetailSchema | undefined) {
  const facts = name ? activeDiscriminants?.get(name) : undefined;
  if (!schema || !facts?.length) return schema;
  const branches = schemaBranches(schema).filter((branch) => facts.every((fact) => {
    const property = branch.type === "object" && branch.properties ? (branch.properties as Record<string, DetailSchema>)[fact.property] : undefined;
    const matched = property?.const === fact.value || (Array.isArray(property?.enum) && property.enum.length === 1 && property.enum[0] === fact.value);
    return "exclude" in fact && fact.exclude ? !matched : matched;
  }));
  if (!branches.length) return schema;
  return branches.length === 1 ? branches[0] : { oneOf: branches };
}

function guardReturns(
  node: Ast | undefined,
  included: Map<string, Set<string>>,
  discriminants: Map<string, Discriminant[]>,
  includedAt: Map<Ast, ReadonlyMap<string, ReadonlySet<string>>>,
  discriminantAt: Map<Ast, ReadonlyMap<string, readonly Discriminant[]>>,
) {
  if (!node) return;
  const seen = new WeakSet<object>();
  const visit = (current: Ast, keys: Map<string, Set<string>>, facts: Map<string, Discriminant[]>) => {
    if (seen.has(current)) return;
    seen.add(current);
    if (current.type === "FunctionDeclaration" || current.type === "FunctionExpression" || current.type === "ArrowFunctionExpression") return;
    if (current.type === "BlockStatement") {
      const localKeys = cloneKeyMap(keys);
      const localFacts = cloneFactMap(facts);
      for (const statement of statementsOf(current)) {
        visit(statement, localKeys, localFacts);
        for (const fact of discriminantGuards(statement)) localFacts.set(fact.name, [...(localFacts.get(fact.name) ?? []), "exclude" in fact && fact.exclude ? { property: fact.property, value: fact.value, exclude: true } : { property: fact.property, value: fact.value }]);
      }
      return;
    }
    if (current.type === "IfStatement") {
      const nextKeys = cloneKeyMap(keys);
      const nextFacts = cloneFactMap(facts);
      for (const [name, key] of inKeys(current.test)) {
        const set = new Set(nextKeys.get(name) ?? []);
        set.add(key);
        nextKeys.set(name, set);
      }
      for (const fact of positiveDiscriminants(current.test)) nextFacts.set(fact.name, [...(nextFacts.get(fact.name) ?? []), { property: fact.property, value: fact.value }]);
      if (current.consequent) visit(current.consequent, nextKeys, nextFacts);
      if (current.alternate) visit(current.alternate, keys, facts);
      return;
    }
    if (current.type === "ReturnStatement") {
      includedAt.set(current, keys);
      discriminantAt.set(current, facts);
    }
    for (const child of Object.values(current)) {
      if (Array.isArray(child)) child.forEach((item) => { if (item && typeof item === "object") visit(item as Ast, keys, facts); });
      else if (child && typeof child === "object") visit(child as Ast, keys, facts);
    }
  };
  visit(node, included, discriminants);
}

function cloneKeyMap(source: ReadonlyMap<string, ReadonlySet<string>>) {
  return new Map([...source].map(([name, keys]) => [name, new Set(keys)]));
}

function cloneFactMap(source: ReadonlyMap<string, readonly Discriminant[]>) {
  return new Map([...source].map(([name, facts]) => [name, [...facts]]));
}

function inKeys(test: Ast | undefined): [string, string][] {
  const value = test ? unwrap(test) : undefined;
  if (!value) return [];
  if (value.type === "LogicalExpression" && value.operator === "&&" && value.left && value.right) return [...inKeys(value.left), ...inKeys(value.right)];
  if (value.type !== "BinaryExpression" || value.operator !== "in" || !value.left || !value.right) return [];
  const key = unwrap(value.left);
  const object = unwrap(value.right);
  if (key.type !== "StringLiteral" || typeof key.value !== "string" || object.type !== "Identifier" || !object.name) return [];
  return [[object.name, key.value]];
}

function discriminantGuards(statement: Ast) {
  if (statement.type !== "IfStatement" || statement.alternate || (!alwaysThrows(statement.consequent) && !alwaysReturns(statement.consequent ?? { type: "EmptyStatement" }))) return [];
  const negative = equalityFacts(statement.test, true);
  if (negative.length) return negative;
  const positive = equalityFacts(statement.test, false).map((fact) => ({ ...fact, exclude: true }));
  if (positive.length) return positive;
  const flag = booleanMemberFact(statement.test);
  return flag ? [{ name: flag.name, property: flag.property, value: !flag.value }] : [];
}

function positiveDiscriminants(test: Ast | undefined) {
  return [...equalityFacts(test, false), ...booleanMemberFacts(test)];
}

function booleanMemberFacts(test: Ast | undefined): { name: string; property: string; value: boolean }[] {
  const value = test ? unwrap(test) : undefined;
  if (value?.type === "LogicalExpression" && value.operator === "&&" && value.left && value.right) return [...booleanMemberFacts(value.left), ...booleanMemberFacts(value.right)];
  const fact = booleanMemberFact(value);
  return fact ? [fact] : [];
}

function booleanMemberFact(test: Ast | undefined): { name: string; property: string; value: boolean } | undefined {
  const value = test ? unwrap(test) : undefined;
  if (!value) return undefined;
  if (value.type === "UnaryExpression" && value.operator === "!" && value.argument) {
    const inner = booleanMemberFact(value.argument);
    return inner ? { name: inner.name, property: inner.property, value: !inner.value } : undefined;
  }
  if (value.computed || (value.type !== "MemberExpression" && value.type !== "OptionalMemberExpression")) return undefined;
  if (value.object?.type !== "Identifier" || !value.object.name || value.property?.type !== "Identifier" || !value.property.name) return undefined;
  return { name: value.object.name, property: value.property.name, value: true };
}

function equalityFacts(test: Ast | undefined, negated: boolean): { name: string; property: string; value: string | number | boolean }[] {
  const value = test ? unwrap(test) : undefined;
  if (!value) return [];
  if (value.type === "LogicalExpression" && value.left && value.right && value.operator === (negated ? "||" : "&&")) return [...equalityFacts(value.left, negated), ...equalityFacts(value.right, negated)];
  if (value.type !== "BinaryExpression" || !value.left || !value.right) return [];
  const operator = negated ? value.operator === "!==" || value.operator === "!=" : value.operator === "===" || value.operator === "==";
  if (!operator) return [];
  const left = unwrap(value.left);
  const right = unwrap(value.right);
  const member = !left.computed && (left.type === "MemberExpression" || left.type === "OptionalMemberExpression") ? left : !right.computed && (right.type === "MemberExpression" || right.type === "OptionalMemberExpression") ? right : undefined;
  const other = member === left ? right : left;
  const literal = other ? literalConstant(other) : undefined;
  if (!member || member.object?.type !== "Identifier" || !member.object.name || member.property?.type !== "Identifier" || !member.property.name || literal === undefined) return [];
  return [{ name: member.object.name, property: member.property.name, value: literal }];
}

function literalConstant(node: Ast): string | number | boolean | undefined {
  if (node.type === "StringLiteral" && typeof node.value === "string") return node.value;
  if (node.type === "NumericLiteral" && typeof node.value === "number") return node.value;
  if (node.type === "BooleanLiteral" && typeof node.value === "boolean") return node.value;
  return undefined;
}

function failureFrom(args: readonly Ast[], constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>): FailureRecord[] {
  const statuses = literalStatuses(args[0], constants, bindings);
  const code = literalString(args[1], constants, bindings);
  const message = literalString(args[2], constants, bindings);
  const known = {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
  };
  if (!statuses) return [{ status: 0, ...known, dynamic: true }];
  return statuses.map((status) => ({ status, ...known, ...(!code ? { dynamic: true } : {}) }));
}

function literalStatuses(expr: Ast | undefined, constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>): number[] | undefined {
  const value = resolveValue(expr, constants, bindings);
  if (value?.type === "NumericLiteral" && typeof value.value === "number") return [value.value];
  if (value?.type !== "ConditionalExpression") return undefined;
  const test = resolveValue(value.test, constants, bindings);
  if (test?.type === "BooleanLiteral" && typeof test.value === "boolean") {
    return literalStatuses(test.value ? value.consequent : value.alternate, constants, bindings);
  }
  const yes = literalStatuses(value.consequent, constants, bindings);
  const no = literalStatuses(value.alternate, constants, bindings);
  return yes && no ? [...new Set([...yes, ...no])] : undefined;
}

function literalString(expr: Ast | undefined, constants: ReadonlyMap<string, Ast>, bindings: ReadonlyMap<string, Ast>): string | undefined {
  const value = resolveValue(expr, constants, bindings);
  if (value?.type === "StringLiteral" && typeof value.value === "string") return value.value;
  if (value?.type !== "MemberExpression" || value.computed || value.property?.type !== "Identifier" || !value.property.name) return undefined;
  const property = objectProperty(resolveValue(value.object, constants, bindings), value.property.name);
  return property ? literalString(property, constants, bindings) : undefined;
}

function objectProperty(object: Ast | undefined, name: string) {
  if (object?.type !== "ObjectExpression") return undefined;
  for (const property of object.properties ?? []) {
    if (property.type !== "ObjectProperty" || property.computed) continue;
    const key = property.key?.type === "Identifier" ? property.key.name : property.key?.type === "StringLiteral" ? property.key.value : undefined;
    if (key === name) return property.value;
  }
  return undefined;
}

function resolveValue(
  expr: Ast | undefined,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  seen = new Set<string>(),
): Ast | undefined {
  if (!expr) return undefined;
  const current = unwrap(expr);
  if (current.type !== "Identifier" || !current.name) return current;
  if (seen.has(current.name)) return undefined;
  const bound = bindings.get(current.name) ?? constants.get(current.name);
  if (!bound) return current;
  const nextSeen = new Set(seen);
  nextSeen.add(current.name);
  return resolveValue(bound, constants, bindings, nextSeen);
}

function unwrap(expr: Ast): Ast {
  let current = expr;
  while (
    current.type === "TSAsExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSTypeAssertion" ||
    current.type === "ParenthesizedExpression"
  ) {
    if (!current.expression) break;
    current = current.expression;
  }
  return current;
}

function constantMap(tree: ReturnType<typeof parse>) {
  const constants = new Map<string, Ast>();
  for (const node of tree.program.body) {
    const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
    if (declaration.type !== "VariableDeclaration" || declaration.kind === "var") continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === "Identifier" && declarator.init) constants.set(declarator.id.name, declarator.init as Ast);
    }
  }
  return constants;
}

function resolveImported(routeFile: string, handlerName: string) {
  return readModuleFacts(routeFile).imports.get(handlerName);
}

function importsOf(tree: ReturnType<typeof parse>, file: string) {
  const imports = new Map<string, string>();
  const aliases = new Map<string, string>();
  const namespaces = new Map<string, string>();
  for (const node of tree.program.body) {
    if (node.type !== "ImportDeclaration" || node.importKind === "type" || typeof node.source.value !== "string") continue;
    const resolved = resolveSource(file, node.source.value);
    if (!resolved) continue;
    for (const specifier of node.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type") {
        imports.set(specifier.local.name, resolved);
        const exported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.local.name;
        aliases.set(specifier.local.name, exported);
      }
      if (specifier.type === "ImportDefaultSpecifier") imports.set(specifier.local.name, resolved);
      if (specifier.type === "ImportNamespaceSpecifier" && specifier.local.type === "Identifier") namespaces.set(specifier.local.name, resolved);
    }
  }
  importAliases.set(imports, aliases);
  importNamespaces.set(imports, namespaces);
  return imports;
}

function namespaceCall(value: Ast, imports: ReadonlyMap<string, string>) {
  const callee = value.type === "CallExpression" && !value.optional ? value.callee : undefined;
  const objectName = callee?.type === "MemberExpression" && !callee.computed && !callee.optional && callee.object?.type === "Identifier" ? callee.object.name : undefined;
  const methodName = callee?.type === "MemberExpression" && callee.property?.type === "Identifier" ? callee.property.name : undefined;
  const file = objectName ? importNamespaces.get(imports)?.get(objectName) : undefined;
  const facts = file ? moduleFacts(file) : undefined;
  const fn = methodName ? facts?.functions.get(methodName) : undefined;
  return fn && facts ? { fn, facts } : undefined;
}

function functionCallSchema(
  target: FunctionNode,
  owner: { file: string; functions: ReadonlyMap<string, FunctionNode>; constants: ReadonlyMap<string, Ast>; imports: ReadonlyMap<string, string> },
  value: Ast,
  functions: ReadonlyMap<string, FunctionNode>,
  constants: ReadonlyMap<string, Ast>,
  bindings: ReadonlyMap<string, Ast>,
  imports: ReadonlyMap<string, string>,
  file: string,
  seen: Set<FunctionNode>,
  locals: ReadonlyMap<string, LocalType>,
) {
  const next = new Set(seen);
  next.add(target);
  const callbacks = callbackResults(target, value.arguments, functions, constants, bindings, imports, file, seen, locals);
  const argumentSeeds = parameterArgumentSchemas(target, value.arguments, constants, bindings, imports, owner.file, locals, owner.functions, next);
  const bodySchema = returnedSchema(target, owner.functions, owner.constants, owner.imports, owner.file, next, callbacks, argumentSeeds);
  const instantiated = instantiatedReturn(target, value.arguments, functions, imports, owner.file);
  const merged = bodySchema && instantiated ? mergeDeclared(bodySchema, instantiated) ?? bodySchema : bodySchema ?? instantiated;
  if (merged?.type || merged?.oneOf) return merged;
  const annotation = explicitReturnType(target);
  const typed = annotation ? annotationSchema(annotation, owner.file, new Set()) : undefined;
  return typed?.type || typed?.oneOf ? typed : undefined;
}

function exportedImportName(imports: ReadonlyMap<string, string>, name: string) {
  return importAliases.get(imports)?.get(name) ?? name;
}

function exportMap(tree: ReturnType<typeof parse>, file: string) {
  const exports = new Map<string, { file: string; name: string }>();
  for (const node of tree.program.body) {
    if (node.type !== "ExportNamedDeclaration" || typeof node.source?.value !== "string") continue;
    const resolved = resolveSource(file, node.source.value);
    if (!resolved) continue;
    for (const specifier of node.specifiers ?? []) {
      if (specifier.type !== "ExportSpecifier" || specifier.exportKind === "type") continue;
      const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : undefined;
      const local = specifier.local.type === "Identifier" ? specifier.local.name : exported;
      if (exported && local) exports.set(exported, { file: resolved, name: local });
    }
  }
  return exports;
}

function reexportedTarget(file: string, name: string, seen = new Set<string>()): { fn: FunctionNode; functions: ReadonlyMap<string, FunctionNode>; constants: ReadonlyMap<string, Ast>; imports: ReadonlyMap<string, string>; file: string } | undefined {
  const key = `${file}#${name}`;
  if (!name || seen.has(key)) return undefined;
  seen.add(key);
  const facts = moduleFacts(file);
  const via = facts?.exports.get(name);
  if (!facts || !via) return undefined;
  const next = moduleFacts(via.file);
  const fn = next?.functions.get(via.name);
  if (fn && next) return { fn, functions: next.functions, constants: next.constants, imports: next.imports, file: next.file };
  return reexportedTarget(via.file, via.name, seen);
}

function functionMap(tree: ReturnType<typeof parse>) {
  const functions = new Map<string, FunctionNode>();
  for (const node of tree.program.body) {
    const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
    if (declaration.type === "FunctionDeclaration" && declaration.id) functions.set(declaration.id.name, declaration);
    if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier" && isFunction(declarator.init)) functions.set(declarator.id.name, declarator.init);
      }
    }
  }
  return functions;
}

function isFunction(node: Node | Ast | null | undefined): node is FunctionNode {
  return node?.type === "FunctionExpression" || node?.type === "ArrowFunctionExpression" || node?.type === "FunctionDeclaration";
}

function isValidatorStatement(node: Node) {
  const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
  if (declaration.type !== "VariableDeclaration") return false;
  return declaration.declarations.some((declarator) => declarator.init?.type === "CallExpression" && declarator.init.callee.type === "Identifier" && declarator.init.callee.name === "defineValidator");
}

function validatorFunction(node: Node): Node {
  const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
  if (declaration.type !== "VariableDeclaration") return node;
  const call = declaration.declarations.find((declarator) => declarator.init?.type === "CallExpression")?.init;
  if (call?.type === "CallExpression" && isFunction(call.arguments[0])) return call.arguments[0];
  return node;
}

function freeIdentifiers(node: Node) {
  const names = new Set<string>();
  const bound = new Set<string>();
  if (isFunction(node)) {
    for (const param of node.params) {
      if (param.type === "Identifier") bound.add(param.name);
    }
  }
  const visit = (current: unknown, parent: { type?: string; computed?: boolean; property?: unknown } | undefined) => {
    if (!current || typeof current !== "object") return;
    const value = current as Node & { name?: string };
    if (value.type === "Identifier" && value.name && !bound.has(value.name)) {
      const member = parent as { type?: string; computed?: boolean; property?: unknown; key?: unknown };
      const property = member?.type === "MemberExpression" && member.property === value && member.computed !== true;
      const objectKey = member?.type === "ObjectProperty" && member.key === value && member.computed !== true;
      if (!property && !objectKey) names.add(value.name);
    }
    if (value.type === "FunctionDeclaration" || value.type === "FunctionExpression" || value.type === "ArrowFunctionExpression") {
      const fn = value as FunctionNode;
      for (const param of fn.params) if (param.type === "Identifier") bound.add(param.name);
    }
    if (value.type === "VariableDeclarator" && value.type === "VariableDeclarator") {
      const declarator = value as unknown as { id?: { type?: string; name?: string } };
      if (declarator.id?.type === "Identifier" && declarator.id.name) bound.add(declarator.id.name);
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === "loc" || key === "start" || key === "end") continue;
      const nextParent = value as { type?: string; computed?: boolean; property?: unknown };
      if (Array.isArray(child)) child.forEach((item) => visit(item, nextParent));
      else if (child && typeof child === "object" && "type" in (child as object)) visit(child, nextParent);
    }
  };
  visit(node, undefined);
  for (const name of bound) names.delete(name);
  names.delete("undefined");
  return names;
}

function importLines(tree: ReturnType<typeof parse>, file: string, needed: ReadonlySet<string>, locals: ReadonlySet<string>) {
  const lines: string[] = [];
  for (const node of tree.program.body) {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") continue;
    const selected = node.specifiers.filter((specifier) => specifier.type !== "ImportSpecifier" || specifier.importKind !== "type").filter((specifier) => needed.has(specifier.local.name) && !locals.has(specifier.local.name));
    if (!selected.length) continue;
    const href = JSON.stringify(resolveSpecifier(file, node.source.value));
    const defaults = selected.filter((specifier) => specifier.type === "ImportDefaultSpecifier").map((specifier) => specifier.local.name);
    const named = selected.flatMap((specifier) => {
      if (specifier.type !== "ImportSpecifier") return [];
      const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;
      return [imported === specifier.local.name ? imported : `${imported} as ${specifier.local.name}`];
    });
    if (defaults.length) lines.push(`import ${defaults[0]} from ${href};`);
    if (named.length) lines.push(`import { ${named.join(", ")} } from ${href};`);
  }
  return lines;
}

const middlewareRegistryFile = fileURLToPath(new URL("../../../../packages/service/app/middlewares.ts", import.meta.url));
const routeModulesFile = fileURLToPath(new URL("../../../../packages/service/app/route-modules.ts", import.meta.url));

export function readScopeMiddlewares(file = middlewareRegistryFile) {
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  const scopes: Record<string, readonly string[]> = {};
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "CallExpression" && current.callee?.type === "Identifier" && current.callee.name === "defineRouteScopeMiddlewares") {
      const argument = current.arguments?.[1];
      if (argument?.type !== "ObjectExpression") throw new Error("Route scope middlewares must be an object literal");
      for (const property of argument.properties ?? []) {
        if (property.type !== "ObjectProperty" || property.computed) throw new Error("Route scope middlewares must be static keys");
        const key = property.key?.type === "Identifier" ? property.key.name : property.key?.type === "StringLiteral" ? property.key.value : undefined;
        if (typeof key !== "string" || !key || property.value?.type !== "ArrayExpression") throw new Error(`Route scope middlewares must list names: ${String(key)}`);
        scopes[key] = (property.value.elements ?? []).map((element) => {
          if (element?.type !== "StringLiteral" || typeof element.value !== "string") throw new Error(`Route scope middleware must be a string: ${key}`);
          return element.value;
        });
      }
    }
    for (const value of Object.values(current)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && "type" in (value as object)) visit(value);
    }
  };
  visit(tree);
  return scopes;
}
const middlewareFactCache = new Map<string, { failures: FailureRecord[]; requestHeaders: RequestHeaderRecord[] }>();
let registryLocations: Map<string, { file: string; exportName: string }> | undefined;

export function readMiddlewareFailures(name: string, routeFiles: readonly string[]) {
  return middlewareFacts(name, routeFiles).failures;
}

export function readMiddlewareHeaders(name: string, routeFiles: readonly string[]) {
  return middlewareFacts(name, routeFiles).requestHeaders;
}

function middlewareFacts(name: string, routeFiles: readonly string[]) {
  const cached = middlewareFactCache.get(name);
  if (cached) return cached;
  const location = locateMiddleware(name, routeFiles);
  const facts = location ? implementationFacts(location.file, location.exportName, new Set()) : { failures: [], requestHeaders: [] };
  middlewareFactCache.set(name, facts);
  return facts;
}

function locateMiddleware(name: string, routeFiles: readonly string[]) {
  const registered = loadRegistryLocations().get(name);
  if (registered) return registered;
  for (const file of [routeModulesFile, ...routeFiles]) {
    const found = importedName(file, name);
    if (found) return found;
  }
  return undefined;
}

function loadRegistryLocations() {
  registryLocations ??= registryMap(middlewareRegistryFile);
  return registryLocations;
}

function registryMap(file: string) {
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  const imports = importsOf(tree, file);
  const locations = new Map<string, { file: string; exportName: string }>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast & { callee?: Ast; arguments?: Ast[] };
    if (current.type === "CallExpression" && current.callee?.type === "Identifier" && current.callee.name === "defineRouteMiddlewares" && current.arguments?.[0]?.type === "ObjectExpression") {
      for (const property of current.arguments[0].properties ?? []) {
        if (property.type !== "ObjectProperty" || property.computed || property.value?.type !== "Identifier" || !property.value.name) continue;
        const key = property.key?.type === "StringLiteral" ? property.key.value : property.key?.type === "Identifier" ? property.key.name : undefined;
        const fileForName = typeof key === "string" ? imports.get(property.value.name) : undefined;
        if (typeof key === "string" && fileForName) locations.set(key, { file: fileForName, exportName: property.value.name });
      }
    }
    for (const value of Object.values(current)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && "type" in (value as object)) visit(value);
    }
  };
  visit(tree);
  return locations;
}

function importedName(file: string, name: string) {
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  const imported = importsOf(tree, file).get(name);
  if (imported) return { file: imported, exportName: name };
  let found: { file: string; exportName: string } | undefined;
  const visit = (node: unknown) => {
    if (found || !node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "VariableDeclarator" && current.id?.type === "ObjectPattern") {
      const specifier = importSpecifier(current.init);
      if (specifier) {
        for (const property of current.id.properties ?? []) {
          if (property.type !== "ObjectProperty") continue;
          const local = property.value?.type === "Identifier" ? property.value.name : undefined;
          const exported = property.key?.type === "Identifier" ? property.key.name : property.key?.type === "StringLiteral" ? property.key.value : undefined;
          if (local === name && typeof exported === "string") {
            found = { file: fileURLToPath(new URL(specifier, pathToFileURL(file))), exportName: exported };
          }
        }
      }
    }
    for (const value of Object.values(current)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && "type" in (value as object)) visit(value);
    }
  };
  visit(tree);
  return found;
}

function importSpecifier(expr: Ast | undefined) {
  const argument = expr?.type === "AwaitExpression" ? expr.argument : expr;
  if (argument?.type !== "CallExpression" || argument.callee?.type !== "Import") return undefined;
  const specifier = argument.arguments?.[0];
  return specifier?.type === "StringLiteral" && typeof specifier.value === "string" ? specifier.value : undefined;
}

function implementationFacts(file: string, exportName: string, seen: Set<string>): { failures: FailureRecord[]; requestHeaders: RequestHeaderRecord[] } {
  const location = resolveExport(file, exportName, seen);
  const key = `${location.file}#${location.exportName}`;
  if (seen.has(key)) return { failures: [], requestHeaders: [] };
  seen.add(key);
  const tree = parse(readFileSync(location.file, "utf8"), { sourceType: "module", plugins });
  const fn = exportedFunction(tree, location.exportName);
  if (!fn) return { failures: [], requestHeaders: [] };
  const failures: FailureRecord[] = [];
  const requestHeaders: RequestHeaderRecord[] = [];
  collect(fn, functionMap(tree), constantMap(tree), new Map(), importsOf(tree, location.file), location.file, [], failures, [], [], requestHeaders, new Set(), 0, location.exportName);
  for (const call of dynamicCalls(fn, location.file)) {
    const next = implementationFacts(call.file, call.exportName, seen);
    failures.push(...next.failures);
    requestHeaders.push(...next.requestHeaders);
  }
  return { failures, requestHeaders: uniqueRequestHeaders(requestHeaders) };
}

function resolveExport(file: string, name: string, seen: Set<string>): { file: string; exportName: string } {
  const key = `${file}#${name}`;
  if (seen.has(key)) return { file, exportName: name };
  const tree = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins });
  const imports = importsOf(tree, file);
  for (const node of tree.program.body) {
    if (node.type !== "ExportNamedDeclaration") continue;
    for (const specifier of node.specifiers) {
      if (specifier.type !== "ExportSpecifier") continue;
      const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value;
      if (exported !== name) continue;
      seen.add(key);
      if (node.source?.value) {
        const resolved = resolveSource(file, node.source.value);
        if (!resolved) continue;
        return resolveExport(resolved, specifier.local.name, seen);
      }
      const imported = imports.get(specifier.local.name);
      if (imported) return resolveExport(imported, specifier.local.name, seen);
    }
  }
  return { file, exportName: name };
}

function exportedFunction(tree: ReturnType<typeof parse>, name: string) {
  for (const node of tree.program.body) {
    const declaration = node.type === "ExportNamedDeclaration" && node.declaration ? node.declaration : node;
    if (declaration.type === "FunctionDeclaration" && declaration.id?.name === name) return declaration;
    if (declaration.type !== "VariableDeclaration") continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type !== "Identifier" || declarator.id.name !== name) continue;
      if (isFunction(declarator.init)) return declarator.init;
      if (declarator.init?.type === "CallExpression" && isFunction(declarator.init.arguments[0])) return declarator.init.arguments[0];
    }
  }
  return undefined;
}

function dynamicCalls(fn: FunctionNode, file: string) {
  const bindings = new Map<string, { file: string; exportName: string }>();
  const calls: { file: string; exportName: string }[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as Ast;
    if (current.type === "VariableDeclarator" && current.id?.type === "ObjectPattern") {
      const specifier = importSpecifier(current.init);
      if (specifier) {
        const resolved = fileURLToPath(new URL(specifier, pathToFileURL(file)));
        for (const property of current.id.properties ?? []) {
          if (property.type !== "ObjectProperty") continue;
          const local = property.value?.type === "Identifier" ? property.value.name : undefined;
          const exported = property.key?.type === "Identifier" ? property.key.name : property.key?.type === "StringLiteral" ? property.key.value : undefined;
          if (local && typeof exported === "string") bindings.set(local, { file: resolved, exportName: exported });
        }
      }
    }
    if (current.type === "CallExpression" && current.callee?.type === "Identifier" && current.callee.name) {
      const binding = bindings.get(current.callee.name);
      if (binding) calls.push(binding);
    }
    for (const value of Object.values(current)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && "type" in (value as object)) visit(value);
    }
  };
  visit(fn);
  return calls;
}

function resolveSpecifier(file: string, specifier: string) {
  if (specifier.startsWith(".")) return pathToFileURL(fileURLToPath(new URL(specifier, pathToFileURL(file)))).href;
  const mapped = packageSourceUrl(specifier);
  if (mapped) return mapped.href;
  if (isAbsolute(specifier)) return pathToFileURL(specifier).href;
  return specifier;
}
