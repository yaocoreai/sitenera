export type DocumentEncoding = "br" | "gzip" | "identity";

export function availableDocumentEncoding(acceptEncoding: string | null, gzipAvailable: boolean): Exclude<DocumentEncoding, "br"> | undefined;
export function availableDocumentEncoding(acceptEncoding: string | null, gzipAvailable: boolean, brotliAvailable: boolean): DocumentEncoding | undefined;
export function availableDocumentEncoding(acceptEncoding: string | null, gzipAvailable: boolean, brotliAvailable = false): DocumentEncoding | undefined {
  if (!acceptEncoding) return "identity";
  const weights = new Map<string, number>();
  for (const item of acceptEncoding.toLowerCase().split(",")) {
    const [name, ...parameters] = item.split(";").map(part => part.trim());
    if (name !== "br" && name !== "gzip" && name !== "identity" && name !== "*") continue;
    const valid = parameters.length === 1 && /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(parameters[0]!);
    const weight = parameters.length === 0 ? 1 : valid ? Number(valid[1]) : 0;
    weights.set(name, Math.min(weights.get(name) ?? 1, weight));
  }
  const gzip = gzipAvailable ? weights.get("gzip") ?? weights.get("*") ?? 0 : 0;
  const brotli = brotliAvailable ? weights.get("br") ?? weights.get("*") ?? 0 : 0;
  if (brotli > 0 && brotli >= gzip && brotli >= (weights.get("identity") ?? 0)) return "br";
  if (gzip > 0 && gzip >= (weights.get("identity") ?? 0)) return "gzip";
  if ((weights.get("identity") ?? (weights.get("*") === 0 ? 0 : 1)) > 0) return "identity";
}
