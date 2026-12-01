export function isCmsTableRow(value: unknown, width?: number): value is readonly string[] {
  return Array.isArray(value)
    && (width === undefined || value.length === width)
    && value.every((cell) => typeof cell === "string");
}

export function isCmsTableValue(value: unknown, width: number): value is readonly (readonly string[])[] {
  return Array.isArray(value) && value.every((row) => isCmsTableRow(row, width));
}
