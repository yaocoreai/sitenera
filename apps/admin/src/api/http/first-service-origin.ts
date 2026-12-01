export function firstServiceOrigin(value: string | undefined, fallback = "http://localhost:3000") {
  const text = value?.trim();
  if (!text) return fallback;
  return text.split(",").map((item) => item.trim()).find(Boolean) || fallback;
}
