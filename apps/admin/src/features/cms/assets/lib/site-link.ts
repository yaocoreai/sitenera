export function linkTranslationKey(_siteId: string, linkId: string) {
  return `cms.link.${linkId}`;
}

export function isPublicLinkHref(value: string) {
  if (!value || value !== value.trim() || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return false;
  if (!/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
