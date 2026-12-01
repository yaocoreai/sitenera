export function sqliteRecordBytes(values: readonly unknown[]) {
  const encoder = new TextEncoder();
  const varintBytes = (value: number) => { let bytes = 1; while (value >= 128 && bytes < 9) { value = Math.floor(value / 128); bytes += 1; } return bytes; };
  let header = 0;
  let payload = 0;
  for (const value of values) {
    if (typeof value === "string" || value instanceof Uint8Array) {
      const bytes = typeof value === "string" ? encoder.encode(value).byteLength : value.byteLength;
      payload += bytes;
      header += varintBytes((typeof value === "string" ? 13 : 12) + bytes * 2);
    } else if (typeof value === "number" || typeof value === "bigint") {
      payload += 8;
      header += 1;
    } else if (value == null) {
      header += 1;
    } else {
      throw new Error("Unsupported SQLite row value");
    }
  }
  let headerBytes = header + varintBytes(header + 1);
  headerBytes = header + varintBytes(headerBytes);
  return headerBytes + payload;
}
