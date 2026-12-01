export type FaqQuestion = Readonly<{ question: string; answer: string }>;

const faqQuestions = Symbol("faqQuestions");
type FaqLocals = { [faqQuestions]?: FaqQuestion[] };

export function collectFaqQuestions(locals: object, questions: readonly FaqQuestion[]) {
  if (questions.length === 0) return;
  const collected = ((locals as FaqLocals)[faqQuestions] ??= []);
  collected.push(...questions);
}

export function readFaqQuestions(locals: object): readonly FaqQuestion[] {
  return (locals as FaqLocals)[faqQuestions] ?? [];
}
