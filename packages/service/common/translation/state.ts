export const translationWorkStates = ["queued", "running", "retry_wait", "failed"] as const;
export type TranslationWorkState = (typeof translationWorkStates)[number];

export const translationWorkStateExpression = `state in (${translationWorkStates.map((state) => `'${state}'`).join(", ")})`;
