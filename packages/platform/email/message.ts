import type { EmailAddress, EmailSubmission } from "@platform/email/contracts.ts";

export function renderEmailData(input: EmailSubmission): string {
  const domain = input.account.from.email.split("@")[1] ?? input.account.host;
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const headers = [
    foldHeader("Date", formatDate(new Date())),
    foldHeader("From", formatAddress(input.account.from)),
    foldHeader("To", input.message.to.map(formatAddress).join(", ")),
    ...(input.message.replyTo
      ? [foldHeader("Reply-To", formatAddress(input.message.replyTo))]
      : []),
    foldHeader("Subject", encodeSubject(input.message.subject)),
    foldHeader("Message-ID", messageId),
    foldHeader("MIME-Version", "1.0"),
  ];
  const body = renderBody(input.message.text, input.message.html);
  return stuffSmtpDots(`${headers.join("\r\n")}\r\n${body}`);
}

export function messageIdFromData(data: string): string {
  const line = data.split("\r\n").find((item) => item.startsWith("Message-ID: "));
  if (!line) throw new Error("Email message is missing Message-ID");
  return line.slice("Message-ID: ".length);
}

export function stuffSmtpDots(value: string): string {
  return value
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

function renderBody(text: string | undefined, html: string | undefined): string {
  const plain = text === undefined ? undefined : normalizeNewlines(text);
  const rich = html === undefined ? undefined : normalizeNewlines(html);
  if (plain && rich) {
    const boundary = `b_${crypto.randomUUID().replaceAll("-", "")}`;
    return [
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(plain),
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(rich),
      `--${boundary}--`,
      "",
    ].join("\r\n");
  }
  const content = plain ?? rich ?? "";
  const type = plain ? "text/plain" : "text/html";
  return [
    `Content-Type: ${type}; charset=utf-8`,
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(content),
    "",
  ].join("\r\n");
}

function normalizeNewlines(value: string): string {
  return value.replaceAll(/\r\n?|\n/g, "\r\n");
}

function formatAddress(address: EmailAddress): string {
  if (!address.name) return address.email;
  return `${encodeDisplayName(address.name)} <${address.email}>`;
}

function encodeSubject(value: string): string {
  const plain = /^[\x20-\x7E]*$/.test(value);
  const fits = value.split(" ").every((token) => token.length <= headerLineLimit - 1);
  return plain && fits ? value : encodeWords(value);
}

const displayAtom = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+$/;
const headerLineLimit = 998;

function encodeDisplayName(value: string): string {
  if (!/^[\x20-\x7E]*$/.test(value)) return encodeWords(value);
  if (displayAtom.test(value)) return value;
  return `"${value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"")}"`;
}

function foldHeader(name: string, value: string): string {
  let rest = `${name}: ${value}`;
  if (rest.length <= headerLineLimit) return rest;
  const lines: string[] = [];
  while (rest.length > headerLineLimit) {
    const breakAt = rest.lastIndexOf(" ", headerLineLimit);
    if (breakAt <= 0) throw new Error("Email header value is too long");
    lines.push(rest.slice(0, breakAt));
    rest = rest.slice(breakAt);
  }
  lines.push(rest);
  return lines.join("\r\n");
}

function encodeWords(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const words: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + 45, bytes.length);
    while (end > start && end < bytes.length && (bytes[end]! & 0b1100_0000) === 0b1000_0000) {
      end -= 1;
    }
    if (end === start) end = Math.min(start + 45, bytes.length);
    words.push(`=?UTF-8?B?${encodeUtf8Base64(bytes.subarray(start, end))}?=`);
    start = end;
  }
  return words.join(" ");
}

export function encodeUtf8Base64(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function wrapBase64(value: string): string {
  const encoded = encodeUtf8Base64(value);
  const lines: string[] = [];
  for (let index = 0; index < encoded.length; index += 76) {
    lines.push(encoded.slice(index, index + 76));
  }
  return lines.join("\r\n");
}

function formatDate(date: Date): string {
  return date.toUTCString().replace("GMT", "+0000");
}
