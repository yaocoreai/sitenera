const localePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

export function publicLocalePathPrefix(path: string) {
  const first = /^\/([^/]+)/.exec(path)?.[1]?.toLowerCase();
  return first && localePattern.test(first) ? first : undefined;
}
