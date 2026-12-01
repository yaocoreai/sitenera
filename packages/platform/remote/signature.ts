const textEncoder = new TextEncoder();

export function buildCanonicalPayload(input: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  contentSha256: string;
  metaHeader?: string;
}): string {
  return [
    input.method.toUpperCase(),
    input.path,
    input.timestamp,
    input.nonce,
    input.contentSha256.toLowerCase(),
    input.metaHeader ?? "",
  ].join("\n");
}

export function encodeBridgeHeaderJson(value: unknown): string {
  const json = JSON.stringify(value);
  const bytes = textEncoder.encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export function decodeBridgeHeaderJson<T>(encoded: string): T {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}
