import { register } from "node:module";

register(new URL("./alias-hooks.mjs", import.meta.url), import.meta.url);
const scanningOpenApi = process.argv.some((arg) => arg.endsWith("openapi-catalog.test.ts"));
const embeddedEval = process.execArgv.includes("--eval") || process.execArgv.includes("-e");
if (!scanningOpenApi && !embeddedEval) await import("../src/boot.ts");
