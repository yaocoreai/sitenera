export function publicEntrySource(title: string, path: string | null | undefined) {
  if (!path?.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f\u007f]/u.test(path)) return null;
  return { title: title || path, href: path };
}
