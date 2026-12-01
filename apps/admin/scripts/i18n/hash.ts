import { createHash } from "node:crypto";

export function textHash(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

export function sceneChecksum(texts: Readonly<Record<string, string>>) {
  return createHash("sha256").update(JSON.stringify(texts)).digest("hex");
}
