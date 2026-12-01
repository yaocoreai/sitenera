const sceneGroup = "admin-ui";

export function sceneKey(relativePath: string) {
  const segments = relativePath
    .replaceAll("\\", "/")
    .replace(/\.[cm]?[jt]sx?$/, "")
    .split("/")
    .map((segment) => segment.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean);
  if (segments.length === 0) throw new Error(`No scene key for ${relativePath}`);
  return `${sceneGroup}.${segments.join(".")}`;
}

export type SceneDescriptions = readonly (readonly [prefix: string, description: string])[];

export function sceneContext(relativePath: string, descriptions: SceneDescriptions) {
  const path = relativePath.replaceAll("\\", "/");
  let best = "";
  let found = "";
  for (const [prefix, description] of descriptions) {
    if (path.startsWith(prefix) && prefix.length >= best.length) {
      best = prefix;
      found = description;
    }
  }
  const base = "Sitenera admin console interface text";
  return found ? `${base}: ${found}` : base;
}
