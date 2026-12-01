import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { extract, type Problem } from "./extract.ts";
import { textHash } from "./hash.ts";
import { sceneContext, sceneKey, type SceneDescriptions } from "./scene.ts";

export type Scene = Readonly<{
  file: string;
  context: string;
  texts: Readonly<Record<string, string>>;
}>;

export type Manifest = Readonly<{
  scenes: Readonly<Record<string, Scene>>;
}>;

export type FileProblem = Problem & Readonly<{ file: string }>;

export type ScanOptions = Readonly<{
  root: string;
  descriptions: SceneDescriptions;
  skip?: (relativePath: string) => boolean;
}>;

const sourcePattern = /\.(ts|tsx)$/;
const usagePattern = /\buseT\s*\(|\bt\s*\(|\bmsg\s*\(|<T[\s>]/;

export function isScannable(relativePath: string, skip?: (relativePath: string) => boolean) {
  const path = relativePath.split(sep).join("/");
  if (!sourcePattern.test(path) || path.endsWith(".d.ts")) return false;
  if (path.startsWith("common/i18n/")) return false;
  return !skip?.(path);
}

export function mayUseText(content: string) {
  return usagePattern.test(content);
}

export function scanFile(file: string, content: string, options: ScanOptions) {
  const path = relative(options.root, file).split(sep).join("/");
  const found = extract(file, content);
  const texts: Record<string, string> = {};
  const problems: FileProblem[] = found.problems.map((problem) => ({ ...problem, file: path }));
  for (const entry of found.entries) {
    const hash = textHash(entry.text);
    const existing = texts[hash];
    if (existing !== undefined && existing !== entry.text) {
      problems.push({ message: `Hash collision between "${existing}" and "${entry.text}"`, line: entry.line, file: path });
    }
    texts[hash] = entry.text;
  }
  return { path, texts, problems };
}

function walk(directory: string, files: string[] = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, files);
    else files.push(path);
  }
  return files;
}

export function buildManifest(entries: ReadonlyMap<string, Readonly<Record<string, string>>>, descriptions: SceneDescriptions) {
  const scenes: Record<string, Scene> = {};
  const problems: FileProblem[] = [];
  for (const [path, texts] of [...entries].sort(([left], [right]) => left.localeCompare(right))) {
    if (Object.keys(texts).length === 0) continue;
    const key = sceneKey(path);
    const existing = scenes[key];
    if (existing) {
      problems.push({ message: `Scene key ${key} is shared with ${existing.file}`, line: 1, file: path });
      continue;
    }
    scenes[key] = { file: path, context: sceneContext(path, descriptions), texts };
  }
  return { manifest: { scenes } satisfies Manifest, problems };
}

export function scanDirectory(options: ScanOptions) {
  const entries = new Map<string, Readonly<Record<string, string>>>();
  const problems: FileProblem[] = [];
  for (const file of walk(options.root)) {
    const path = relative(options.root, file).split(sep).join("/");
    if (!isScannable(path, options.skip)) continue;
    const content = readFileSync(file, "utf8");
    if (!mayUseText(content)) continue;
    const scanned = scanFile(file, content, options);
    entries.set(path, scanned.texts);
    problems.push(...scanned.problems);
  }
  const built = buildManifest(entries, options.descriptions);
  return { manifest: built.manifest, problems: [...problems, ...built.problems] };
}
