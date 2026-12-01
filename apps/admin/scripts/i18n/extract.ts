import ts from "typescript";

export const messageComponent = "AdminI18nMessage";

export type Entry = Readonly<{
  text: string;
  line: number;
}>;

export type Problem = Readonly<{
  message: string;
  line: number;
}>;

export type Edit = Readonly<{
  start: number;
  end: number;
  replacement: string;
}>;

export type Extraction = Readonly<{
  entries: readonly Entry[];
  problems: readonly Problem[];
  edits: readonly Edit[];
}>;

const genericName = /^value\d*$/;
const placeholder = /\{(\w+)\}/g;

function literalText(node: ts.Node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function placeholderNames(text: string) {
  return [...text.matchAll(placeholder)].map((match) => match[1]!);
}

function jsxText(raw: string) {
  const lines = raw.split(/\r\n|\n|\r/);
  let result = "";
  lines.forEach((line, index) => {
    let value = line.replaceAll("\t", " ");
    if (index !== 0) value = value.trimStart();
    if (index !== lines.length - 1) value = value.trimEnd();
    if (!value) return;
    if (index !== lines.length - 1) value += " ";
    result += value;
  });
  return result;
}

function variableName(expression: ts.Expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.name)) return expression.name.text;
  return undefined;
}

function templateOf(node: ts.JsxElement, sourceFile: ts.SourceFile, problems: Problem[]) {
  let text = "";
  const values = new Map<string, string>();
  for (const child of node.children) {
    if (ts.isJsxText(child)) {
      text += jsxText(child.text);
      continue;
    }
    if (ts.isJsxExpression(child) && child.expression) {
      const literal = literalText(child.expression);
      if (literal !== undefined) {
        text += literal;
        continue;
      }
      const name = variableName(child.expression);
      const source = child.expression.getText(sourceFile);
      if (!name || genericName.test(name)) {
        problems.push({ message: `<T> variable needs a descriptive name: {${source}}`, line: lineOf(sourceFile, child) });
        return undefined;
      }
      const existing = values.get(name);
      if (existing !== undefined && existing !== source) {
        problems.push({ message: `<T> variable name {${name}} maps to different expressions`, line: lineOf(sourceFile, child) });
        return undefined;
      }
      values.set(name, source);
      text += `{${name}}`;
      continue;
    }
    if (ts.isJsxExpression(child)) continue;
    problems.push({ message: "<T> only supports text and variables inside", line: lineOf(sourceFile, child) });
    return undefined;
  }
  return { text: text.trim(), values };
}

function callProblems(node: ts.CallExpression, text: string, sourceFile: ts.SourceFile, problems: Problem[]) {
  const line = lineOf(sourceFile, node);
  for (const name of placeholderNames(text)) {
    if (genericName.test(name)) problems.push({ message: `Placeholder {${name}} needs a descriptive name`, line });
  }
  const values = node.arguments[1];
  if (!values || !ts.isObjectLiteralExpression(values)) return;
  if (values.properties.some((property) => ts.isSpreadAssignment(property))) return;
  const provided = new Set(
    values.properties.flatMap((property) =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && ts.isIdentifier(property.name)
        ? [property.name.text]
        : [],
    ),
  );
  for (const name of placeholderNames(text)) {
    if (!provided.has(name)) problems.push({ message: `Placeholder {${name}} is not provided`, line });
  }
}

function textCandidates(expression: ts.Expression): readonly ts.Expression[] {
  if (ts.isParenthesizedExpression(expression)) return textCandidates(expression.expression);
  if (ts.isConditionalExpression(expression)) {
    return [...textCandidates(expression.whenTrue), ...textCandidates(expression.whenFalse)];
  }
  if (ts.isBinaryExpression(expression) &&
      (expression.operatorToken.kind === ts.SyntaxKind.BarBarToken || expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
    return [...textCandidates(expression.left), ...textCandidates(expression.right)];
  }
  return [expression];
}

export function extract(fileName: string, content: string, scene?: string): Extraction {
  const sourceFile = ts.createSourceFile(
    fileName,
    content,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const entries: Entry[] = [];
  const problems: Problem[] = [];
  const edits: Edit[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (name === "t" || name === "msg") {
        const first = node.arguments[0];
        let collected = false;
        for (const candidate of first ? textCandidates(first) : []) {
          const text = literalText(candidate);
          if (text !== undefined) {
            const trimmed = text.trim();
            if (!trimmed) continue;
            entries.push({ text: trimmed, line: lineOf(sourceFile, candidate) });
            collected = true;
            if (name === "t") callProblems(node, trimmed, sourceFile, problems);
          } else if (ts.isTemplateExpression(candidate) || (ts.isBinaryExpression(candidate) && candidate.operatorToken.kind === ts.SyntaxKind.PlusToken && (ts.isStringLiteral(candidate.left) || ts.isStringLiteral(candidate.right)))) {
            problems.push({ message: `${name}() needs a string literal, not a built string`, line: lineOf(sourceFile, candidate) });
          }
        }
        const last = node.arguments.at(-1);
        if (name === "t" && collected && scene && last && node.arguments.length <= 2) {
          edits.push({
            start: last.end,
            end: last.end,
            replacement: (node.arguments.length === 1 ? ", undefined, " : ", ") + JSON.stringify(scene),
          });
        }
      }
    }
    if (ts.isJsxElement(node) && ts.isIdentifier(node.openingElement.tagName) && node.openingElement.tagName.text === "T") {
      const built = templateOf(node, sourceFile, problems);
      if (built?.text) {
        entries.push({ text: built.text, line: lineOf(sourceFile, node) });
        if (scene) {
          const values = [...built.values].map(([key, source]) => key === source ? key : `${key}: ${source}`).join(", ");
          const replacement = `<${messageComponent} source={${JSON.stringify(built.text)}} scene={${JSON.stringify(scene)}}${values ? ` values={{ ${values} }}` : ""} />`;
          edits.push({ start: node.getStart(sourceFile), end: node.getEnd(), replacement });
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { entries, problems, edits };
}

export function applyEdits(content: string, edits: readonly Edit[]) {
  let result = content;
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  }
  return result;
}
