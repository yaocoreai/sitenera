export type LogStatus = "info" | "warn" | "error";

export type LogInput = Readonly<{
  module: string;
  feature: string;
  message?: string;
  error?: unknown;
}>;

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function detailText(fields: object): string {
  return Object.entries(fields)
    .map(([key, value]) => `${key}=${fieldText(value)}`)
    .join(" ");
}

function fieldText(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "object") return JSON.stringify(value) ?? "null";
  return String(value);
}

function clock(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

export function logLine(input: LogInput, now = new Date()): string {
  const description = [input.message, input.error === undefined ? "" : errorText(input.error)]
    .filter((part) => part)
    .join(" ");
  const head = `${clock(now)} [${input.module} / ${input.feature}]`;
  return description ? `${head} ${description}` : head;
}

const dim = paint("\x1b[2m", "\x1b[22m");
const bold = paint("\x1b[1m", "\x1b[22m");
const red = paint("\x1b[31m", "\x1b[39m");
const yellow = paint("\x1b[33m", "\x1b[39m");
const blue = paint("\x1b[34m", "\x1b[39m");

function paint(open: string, close: string) {
  return (text: string) => `${open}${text}${close}`;
}

export function colorLogLine(status: LogStatus, line: string): string {
  const timeEnd = line.indexOf(" ");
  const badgeEnd = line.indexOf("]", timeEnd + 1);
  const time = timeEnd === -1 ? line : line.slice(0, timeEnd);
  const badge = timeEnd === -1 || badgeEnd === -1 ? "" : line.slice(timeEnd + 1, badgeEnd + 1);
  const rest = badgeEnd === -1 ? "" : line.slice(badgeEnd + 1);
  const prefix = badge ? ` ${badge}` : "";
  if (status === "error") return red(bold(time) + prefix) + rest;
  if (status === "warn") return yellow(bold(time) + prefix) + rest;
  return dim(time) + (badge ? ` ${blue(badge)}` : "") + rest;
}

function useColor() {
  if (typeof window !== "undefined") return false;
  const proc = (globalThis as { process?: { stdout?: { isTTY?: boolean }; env?: Record<string, string | undefined>; argv?: readonly string[]; platform?: string } }).process;
  if (!proc) return false;
  const env = proc.env ?? {};
  const argv = proc.argv ?? [];
  if (env.NO_COLOR || argv.includes("--no-color")) return false;
  if (env.FORCE_COLOR || argv.includes("--color") || proc.platform === "win32" || env.CI) return true;
  return Boolean(proc.stdout?.isTTY) && env.TERM !== "dumb";
}

function write(status: LogStatus, input: LogInput) {
  const line = logLine(input);
  console[status](useColor() ? colorLogLine(status, line) : line);
}

export const log = {
  info(input: LogInput) {
    write("info", input);
  },
  warn(input: LogInput) {
    write("warn", input);
  },
  error(input: LogInput) {
    write("error", input);
  },
};

export function inlineErrorLog(input: Readonly<{ module: string; feature: string; message?: string }>, binding = "error"): string {
  const head = `[${input.module} / ${input.feature}]${input.message ? ` ${input.message}` : ""}`;
  return `console.error((function(){var d=new Date();function p(n){return (n<10?"0":"")+n}var text=${binding} instanceof Error?${binding}.message:String(${binding});var line=p(d.getHours())+":"+p(d.getMinutes())+":"+p(d.getSeconds())+" "+${JSON.stringify(head)};if(text)line+=" "+text;return line})())`;
}
