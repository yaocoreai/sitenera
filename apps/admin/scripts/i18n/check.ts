import { resolve } from "node:path";
import { scanDirectory } from "./scan.ts";
import { sceneDescriptions, skipAdminI18nPath } from "./descriptions.ts";

const result = scanDirectory({
  root: resolve(import.meta.dirname, "../../src"),
  descriptions: sceneDescriptions,
  skip: skipAdminI18nPath,
});

for (const problem of result.problems) {
  console.error(`${problem.file}:${problem.line} ${problem.message}`);
}

const scenes = Object.values(result.manifest.scenes);
const count = scenes.reduce((total, scene) => total + Object.keys(scene.texts).length, 0);
console.log(`${scenes.length} scenes, ${count} messages, ${result.problems.length} problems`);
process.exitCode = result.problems.length ? 1 : 0;
