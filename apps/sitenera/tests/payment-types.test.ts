import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import ts from "typescript";

it("preserves payment and other capability types on the application context", () => {
  const root = process.cwd();
  const configFile = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  assert.equal(configFile.error, undefined);
  const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
  const virtual = join(root, "__payment_typecheck__.ts");
  const source = `import type { AppContext } from "./packages/service/common/app/context.ts";
declare const app: AppContext;
const payment: Promise<import("./packages/service/common/payment/contracts.ts").Payment> = app.payment();
const database = app.database();
const queue = app.queue();
void [payment, database, queue];`;
  const host = ts.createCompilerHost({ ...config.options, noEmit: true });
  const readSource = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => fileName === virtual
    ? ts.createSourceFile(fileName, source, languageVersion, true)
    : readSource(fileName, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram([virtual], { ...config.options, noEmit: true }, host);
  const context = program.getSourceFile(join(root, "packages/service/common/app/context.ts"));
  const entry = program.getSourceFile(virtual);
  assert.ok(context && entry);
  const errors = [...program.getSemanticDiagnostics(context), ...program.getSemanticDiagnostics(entry)];
  assert.deepEqual(errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")), []);
});
