export async function paymentSubjectIdentity(kind: string, id: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([kind, id]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `sitenera_${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
