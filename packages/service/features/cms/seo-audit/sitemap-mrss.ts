import type { SaxesTagNS } from "saxes";
import type { SitemapMedia } from "./sitemap.ts";

const media = "http://search.yahoo.com/mrss/";
const inheritedFields = ["title", "description", "thumbnail", "player"];

type Item = { page: string; videos: Scope[] };
type Scope = {
  kind: "channel" | "item" | "group" | "content"; depth: number; parent?: Scope; item?: Item;
  fields: Map<string, string[]>; nestedFields: Set<string>;
};

function addField(scope: Scope, field: string, value: string) {
  const values = scope.fields.get(field) ?? [];
  values.push(value.trim());
  scope.fields.set(field, values);
}

function effectiveVideo(scope: Scope): SitemapMedia {
  const fields = new Map(scope.fields);
  const nestedFields = new Set(scope.nestedFields);
  for (let ancestor = scope.parent; ancestor; ancestor = ancestor.parent) {
    for (const field of inheritedFields) {
      const values = ancestor.fields.get(field);
      if (!fields.has(field) && values) {
        fields.set(field, values);
        if (ancestor.nestedFields.has(field)) nestedFields.add(field);
      }
    }
  }
  return { kind: "mrss", fields, nestedFields };
}

export function createMediaRss(collect: (page: string, entries: SitemapMedia[]) => void) {
  const items: Item[] = [];
  let active: Scope | undefined;
  let textField: { name: string; depth: number; value: string } | undefined;

  function open(tag: SaxesTagNS, depth: number) {
    if (textField && depth === textField.depth + 1) active?.nestedFields.add(textField.name);
    if (tag.uri === "" && tag.local === "channel" && depth === 2) {
      active = { kind: "channel", depth, fields: new Map(), nestedFields: new Set() };
      return;
    }
    if (!active || depth !== active.depth + 1) return;
    if (tag.uri === "" && tag.local === "item" && active.kind === "channel") {
      active = { kind: "item", depth, parent: active, item: { page: "", videos: [] }, fields: new Map(), nestedFields: new Set() };
      return;
    }
    if (tag.uri !== media) return;
    if (tag.local === "group" && active.kind === "item") {
      active = { kind: "group", depth, parent: active, item: active.item, fields: new Map(), nestedFields: new Set() };
    } else if (tag.local === "content" && (active.kind === "item" || active.kind === "group")) {
      active = { kind: "content", depth, parent: active, item: active.item, fields: new Map(), nestedFields: new Set() };
      for (const field of ["medium", "url", "type", "duration"]) {
        const value = tag.attributes[field]?.value;
        if (value !== undefined) addField(active, field, value);
      }
    } else if (tag.local === "thumbnail" || tag.local === "player") {
      addField(active, tag.local, tag.attributes.url?.value ?? "");
    } else if (tag.local === "title" || tag.local === "description") {
      textField = { name: tag.local, depth, value: "" };
    }
  }

  function close(depth: number) {
    if (!active) return;
    if (textField?.depth === depth) {
      addField(active, textField.name, textField.value);
      textField = undefined;
    }
    if (active.depth !== depth) return;
    if (active.kind === "content") {
      const medium = active.fields.get("medium")?.[0]?.toLowerCase();
      const type = active.fields.get("type")?.[0]?.toLowerCase();
      if (medium === "video" || type?.startsWith("video/")) active.item?.videos.push(active);
    } else if (active.kind === "item" && active.item?.videos.length) {
      items.push(active.item);
    }
    active = active.parent;
  }

  return {
    open, close,
    text(value: string, depth: number) { if (textField?.depth === depth) textField.value += value; },
    page(url: string) { if (active?.kind === "item" && active.item && !active.item.page) active.item.page = url; },
    finish() { for (const item of items) collect(item.page, item.videos.map(effectiveVideo)); },
  };
}
