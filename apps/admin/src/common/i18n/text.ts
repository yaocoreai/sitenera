import { Children, type ReactNode } from "react";

import { getLocale } from "./locale";
import { messageLocations } from "./manifest";
import { lookup } from "./store";
import { fill, type Message, type MessageValues } from "./values";

export function t(source: string, values?: MessageValues, scene?: string) {
  const text = source.trim();
  if (!text) return source;
  const locale = getLocale();
  let message = text;
  if (locale !== "en") {
    const locations = messageLocations(text);
    const local = scene && locations.find((location) => location.scene === scene);
    if (local) {
      message = lookup(locale, local.scene, local.id) ?? text;
    } else {
      let translated: string | undefined;
      for (const location of locations) {
        translated = lookup(locale, location.scene, location.id);
        if (translated !== undefined) break;
      }
      message = translated ?? text;
    }
  }
  const filled = fill(message, values);
  if (filled === text) return source;
  return source.replace(text, () => filled);
}

export function msg(text: string) {
  return text;
}

export function translateNode(node: ReactNode): ReactNode {
  if (typeof node === "string") return node.trim() ? t(node) : node;
  if (typeof node === "number") return node;
  if (Array.isArray(node)) return Children.map(node, translateNode);
  return node;
}

export function resolveMessage(message: Message) {
  return typeof message === "string" ? t(message) : t(message.id, message.values);
}
