export type PublicEntrySearchTerm = Readonly<{
  text: string;
  pattern?: string;
  variant?: RegExp;
}>;

export function publicEntrySearchTerm(text: string, locale = ""): PublicEntrySearchTerm {
  if (!/^en(?:-|$)/i.test(locale) || !/^[a-z]+(?:[ -][a-z]+)*$/.test(text)) return { text };
  const words = text.split(/[ -]/);
  const roots = words.map(word => word.length >= 8 ? word.replace(/(?:able|ible)$/, "") : word);
  if (roots.every((root, index) => root === words[index])) return { text };
  const wordPattern = roots.map((root, index) => roots[index] === words[index] ? root : root + "[a-z]*").join("\\b[ -]+(?:[a-z]+[ -]+){0,3}\\b");
  return {
    text,
    pattern: "%" + roots.join("%") + "%",
    variant: new RegExp("\\b" + wordPattern + "\\b"),
  };
}

export function entrySearchPosition(text: string, term: PublicEntrySearchTerm) {
  const exact = text.indexOf(term.text);
  return exact >= 0 ? exact : term.variant?.exec(text)?.index ?? -1;
}
