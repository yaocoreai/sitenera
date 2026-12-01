export const cryptoPurposePattern = /^[a-z][a-z0-9.-]{2,127}$/;

export function isCryptoPurpose(value: string): boolean {
  return cryptoPurposePattern.test(value);
}

export type CryptoPurpose =
  | string
  | Readonly<{ domain: string; purpose: string }>;

export type CryptoService = Readonly<{
  encrypt(value: string, purpose: string): Promise<string>;
  decrypt(value: string, purpose: string): Promise<string>;
  digest(value: string, purpose: CryptoPurpose): Promise<string>;
  hasOpsKey(): boolean;
  sha256(bytes: Uint8Array): Promise<string>;
  sign(message: string): Promise<string>;
  verify(message: string, signature: string): Promise<boolean>;
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, passwordHash: string): Promise<boolean>;
}>;
