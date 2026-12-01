import { parse, type ParserPlugin } from "@babel/parser";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const plugins: ParserPlugin[] = ["typescript"];
const mockRoute = new URL("./mock-route.ts", import.meta.url).href;
const mockModule = new URL("./mock-module.ts", import.meta.url).href;
const mockValidator = new URL("./mock-validator.ts", import.meta.url).href;
const mockMiddleware = new URL("./mock-middleware.ts", import.meta.url).href;
const exportCache = new Map<string, string>();
let installed = false;

function posix(url: string) {
  return fileURLToPath(url).replaceAll("\\", "/");
}

function redirected(path: string) {
  if (path.endsWith("/packages/service/common/route/definition.ts")) return mockRoute;
  if (path.endsWith("/packages/service/common/route/module.ts")) return mockModule;
  if (path.endsWith("/packages/service/common/route/validator.ts")) return mockValidator;
  if (path.endsWith("/packages/service/common/route/middleware.ts")) return mockMiddleware;
  return undefined;
}

function shouldStub(parentURL: string | undefined, target: string) {
  if (!parentURL?.startsWith("file:")) return false;
  const parent = posix(parentURL);
  if (!parent.includes("/packages/service/") || !target.includes("/packages/service/")) return false;
  if (redirected(target) || target.endsWith("/route.ts") || target.endsWith("/validator.ts")) return false;
  return (
    parent.endsWith("/route.ts") ||
    parent.endsWith("/packages/service/app/route-modules.ts") ||
    parent.endsWith("/packages/service/app/middlewares.ts")
  );
}

function sameTarget(parentURL: string, specifier: string, targetURL: string) {
  try {
    return new URL(specifier, parentURL).href === targetURL;
  } catch {
    return false;
  }
}

function stubSource(parentURL: string, targetURL: string) {
  const cacheKey = `${parentURL} ${targetURL}`;
  const cached = exportCache.get(cacheKey);
  if (cached) return cached;
  const tree = parse(readFileSync(fileURLToPath(parentURL), "utf8"), { sourceType: "module", plugins });
  const names = new Set<string>();
  const namespaces = new Set<string>();
  let hasDefault = false;
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const current = node as {
      type?: string;
      importKind?: string;
      source?: { value?: string };
      specifiers?: { type: string; importKind?: string; local: { name: string } }[];
      init?: { type?: string; argument?: { type?: string; source?: { value?: string } } };
      id?: { type?: string; properties?: { type?: string; value?: { type?: string; name?: string }; key?: { type?: string; name?: string } }[] };
    };
    if (current.type === "ImportDeclaration" && current.importKind !== "type" && current.source?.value && sameTarget(parentURL, current.source.value, targetURL)) {
      for (const specifier of current.specifiers ?? []) {
        if (specifier.importKind === "type") continue;
        if (specifier.type === "ImportDefaultSpecifier") hasDefault = true;
        else if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name);
        else if (specifier.type === "ImportSpecifier") names.add(specifier.local.name);
      }
    }
    if (current.type === "VariableDeclarator" && current.init?.type === "AwaitExpression") {
      const imported = current.init.argument as { type?: string; source?: { value?: string }; callee?: { type?: string }; arguments?: { type?: string; value?: string }[] } | undefined;
      const specifier = imported?.type === "ImportExpression"
        ? imported.source?.value
        : imported?.type === "CallExpression" && imported.callee?.type === "Import" && imported.arguments?.[0]?.type === "StringLiteral"
          ? imported.arguments[0].value
          : undefined;
      if (specifier && sameTarget(parentURL, specifier, targetURL) && current.id?.type === "ObjectPattern") {
        for (const property of current.id.properties ?? []) {
          if (property.type !== "ObjectProperty") continue;
          const local = property.value?.type === "Identifier" ? property.value.name : property.key?.name;
          if (local) names.add(local);
        }
      }
    }
    for (const value of Object.values(current)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && "type" in (value as object)) visit(value);
    }
  };
  visit(tree);
  const lines = [
    `import { noteStub } from ${JSON.stringify(mockRoute)};`,
    `noteStub(${JSON.stringify(targetURL)});`,
  ];
  if (hasDefault) lines.push("export default function() {}");
  for (const name of namespaces) {
    lines.push(`export const ${name} = new Proxy({}, { get: () => () => {} });`);
  }
  for (const name of names) {
    if (/^[A-Za-z_$][\w$]*$/.test(name)) lines.push(`export function ${name}() {}`);
  }
  if (!hasDefault && names.size === 0 && namespaces.size === 0) lines.push("export {};");
  const source = lines.join("\n");
  exportCache.set(cacheKey, source);
  return source;
}

export function installHook() {
  if (installed) return;
  installed = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("openapi-stub:")) return { url: specifier, shortCircuit: true };
      const resolved = nextResolve(specifier, context);
      if (!resolved.url.startsWith("file:")) return resolved;
      const target = posix(resolved.url);
      const replacement = redirected(target);
      if (replacement) return { url: replacement, shortCircuit: true };
      if (shouldStub(context.parentURL, target)) {
        return {
          url: `openapi-stub:${encodeURIComponent(context.parentURL ?? "")}:${encodeURIComponent(resolved.url)}`,
          shortCircuit: true,
        };
      }
      return resolved;
    },
    load(url, context, nextLoad) {
      if (!url.startsWith("openapi-stub:")) return nextLoad(url, context);
      const encoded = url.slice("openapi-stub:".length);
      const splitAt = encoded.indexOf(":");
      return {
        format: "module",
        source: stubSource(decodeURIComponent(encoded.slice(0, splitAt)), decodeURIComponent(encoded.slice(splitAt + 1))),
        shortCircuit: true,
      };
    },
  });
}
