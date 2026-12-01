export function formListIndexId(index: number) {
  return String(index + 1);
}

export function assignFormArrayItemIds<T extends object>(items: readonly T[]): T[] {
  return items.map((item, index) => ({ ...item, id: formListIndexId(index) }));
}
