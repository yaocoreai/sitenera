export const chatMarks = ["pending", "useful", "spam"] as const;
export type ChatMark = (typeof chatMarks)[number];

/** New rows stay pending until someone marks them. Only spam is the batch-delete set. */
export function chatMark(value: unknown): ChatMark {
  if (value === "pending" || value === "useful" || value === "spam") return value;
  return "pending";
}
