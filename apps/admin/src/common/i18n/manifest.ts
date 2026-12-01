/// <reference path="../../vite-env.d.ts" />

export type SceneEntry = Readonly<{
  context: string;
  checksum: string;
  texts: Readonly<Record<string, string>>;
}>;

export type SceneManifest = Readonly<Record<string, SceneEntry>>;

type MessageLocation = Readonly<{ scene: string; id: string }>;
let locations = new Map<string, MessageLocation[]>();
let pending: Promise<SceneManifest> | undefined;

export function installManifest<T extends Readonly<Record<string, Pick<SceneEntry, "texts">>>>(loaded: T) {
  const index = new Map<string, MessageLocation[]>();
  for (const [scene, entry] of Object.entries(loaded)) {
    for (const [id, text] of Object.entries(entry.texts)) {
      const matches = index.get(text) ?? [];
      matches.push({ scene, id });
      index.set(text, matches);
    }
  }
  locations = index;
  return loaded;
}

export function loadManifest() {
  pending ??= import("virtual:i18n-manifest").then((module) => installManifest(module.default)).catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

export function messageLocations(text: string) {
  return locations.get(text) ?? [];
}
