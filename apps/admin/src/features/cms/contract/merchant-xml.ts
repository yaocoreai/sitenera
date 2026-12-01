export type MerchantDocument = Readonly<{
  channel: Readonly<{ title: string; link: string; description: string }>;
  items: readonly Readonly<Record<string, readonly string[]>>[];
}>;

export function merchantXml(document: MerchantDocument) {
  const channel = [
    element("title", document.channel.title),
    element("link", document.channel.link),
    element("description", document.channel.description),
    ...document.items.map((item) => {
      const attributes = Object.entries(item).flatMap(([key, values]) => values.map((value) => element(`g:${key}`, value)));
      return `<item>${attributes.join("")}</item>`;
    }),
  ].join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>${channel}</channel></rss>\n`;
}

function element(name: string, value: string) {
  return `<${name}>${xmlText(value)}</${name}>`;
}

function xmlText(value: string) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/[&<>]/g, (char) => (
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"
  ));
}
