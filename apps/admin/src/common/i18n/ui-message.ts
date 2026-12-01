type UiSurface = Readonly<{
  sources: ReadonlySet<string>;
  translations: ReadonlyMap<string, string>;
}>;

export function overlayUiMessage(message: string, surface: UiSurface | null) {
  if (!message || !surface?.sources.size) return message;
  const hits = [...surface.sources].filter((source) => source && message.includes(source));
  if (!hits.length) return message;
  hits.sort((left, right) => right.length - left.length);
  const pattern = new RegExp(hits.map((source) => source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return message.replace(pattern, (source) => surface.translations.get(source) || source);
}
