import type { PagePayload } from "./payload.ts";
import { currentEntry, entryHref, entryTitle, readString } from "./refs.ts";

export function pageBreadcrumbs(payload: PagePayload) {
  const items = (payload.ancestors ?? []).flatMap(({ title, path }) => {
    const href = entryHref({ path }, payload);
    return title.trim() && href ? [{ label: title.trim(), href, current: false }] : [];
  });
  const entry = currentEntry(payload);
  const label = (entryTitle(payload.module.key, entry.fields) || readString(entry.fields.title)).trim();
  if (label) items.push({ label, href: entryHref(entry, payload), current: true });
  return items;
}
