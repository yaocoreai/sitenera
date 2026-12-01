export function createAccessToken() {
  return createToken("at");
}

export function createRefreshToken() {
  return createToken("rt");
}

export function createPasswordResetToken() {
  return createToken("pr");
}

export function createSessionId() {
  return globalThis.crypto.randomUUID();
}

function createToken(prefix: "at" | "rt" | "pr") {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const secret = btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${prefix}-${globalThis.crypto.randomUUID()}-${secret}`;
}
