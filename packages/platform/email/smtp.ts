import type { EmailReceipt, EmailSubmission } from "@platform/email/contracts.ts";
import { encodeUtf8Base64, messageIdFromData, renderEmailData } from "./message.ts";

const timeoutMs = 30_000;

export type SmtpStream = Readonly<{
  read(): Promise<Uint8Array | null>;
  write(data: string): Promise<void>;
  close(): void;
}>;

export async function sendSmtp(input: EmailSubmission): Promise<EmailReceipt> {
  const socket = await connectTls(input.account.host, input.account.port);
  try {
    return await deliverSmtp(socket, input);
  } finally {
    socket.close();
  }
}

export async function deliverSmtp(
  stream: SmtpStream,
  input: EmailSubmission,
): Promise<EmailReceipt> {
  const reader = new ReplyReader(stream);
  await expectReply(reader, [220], "greeting");
  const domain = input.account.from.email.split("@")[1] ?? input.account.host;
  await command(stream, reader, `EHLO ${domain}`, [250], "EHLO");
  await command(stream, reader, "AUTH LOGIN", [334], "AUTH");
  await command(stream, reader, base64(input.account.username), [334], "username");
  await command(stream, reader, base64(input.password), [235], "password");
  await command(
    stream,
    reader,
    `MAIL FROM:<${input.account.from.email}>`,
    [250],
    "MAIL FROM",
  );
  for (const recipient of input.message.to) {
    await command(stream, reader, `RCPT TO:<${recipient.email}>`, [250, 251], "RCPT TO");
  }
  await command(stream, reader, "DATA", [354], "DATA");
  const data = renderEmailData(input);
  await stream.write(`${data}\r\n.\r\n`);
  await expectReply(reader, [250], "message");
  const id = messageIdFromData(data);
  try {
    await command(stream, reader, "QUIT", [221], "QUIT");
  } catch {
  }
  return Object.freeze({ id });
}

type TlsSocket = {
  setTimeout(timeout: number): void;
  on(event: "data", listener: (chunk: Uint8Array) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "timeout", listener: () => void): void;
  on(event: "close", listener: () => void): void;
  once(event: "secureConnect", listener: () => void): void;
  write(data: string, encoding: "utf8", callback: (error?: Error | null) => void): void;
  end(): void;
  destroy(): void;
};

async function connectTls(host: string, port: number): Promise<SmtpStream> {
  const specifier = "node:tls";
  const tls = (await import(/* @vite-ignore */ specifier)) as {
    connect(options: { host: string; port: number; servername: string }): TlsSocket;
  };
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host });
    const chunks: Uint8Array[] = [];
    let waiting: ((chunk: Uint8Array | null) => void) | undefined;
    let rejectRead: ((error: Error) => void) | undefined;
    let opened = false;
    let closed = false;

    const fail = (error: Error) => {
      socket.destroy();
      if (!opened) {
        opened = true;
        reject(error);
        return;
      }
      const pending = rejectRead;
      waiting = undefined;
      rejectRead = undefined;
      pending?.(error);
    };

    socket.setTimeout(timeoutMs);
    socket.on("data", (chunk) => {
      const bytes = new Uint8Array(chunk);
      const pending = waiting;
      if (!pending) {
        chunks.push(bytes);
        return;
      }
      waiting = undefined;
      rejectRead = undefined;
      pending(bytes);
    });
    socket.on("error", fail);
    socket.on("timeout", () => fail(new Error("SMTP connection timed out")));
    socket.on("close", () => {
      closed = true;
      const pending = waiting;
      waiting = undefined;
      rejectRead = undefined;
      pending?.(null);
    });
    socket.once("secureConnect", () => {
      if (opened) return;
      opened = true;
      resolve({
        read() {
          const queued = chunks.shift();
          if (queued) return Promise.resolve(queued);
          if (closed) return Promise.resolve(null);
          return new Promise((resolveRead, rejectNext) => {
            waiting = resolveRead;
            rejectRead = rejectNext;
          });
        },
        write(data: string) {
          return new Promise((resolveWrite, rejectWrite) => {
            socket.write(data, "utf8", (error) => {
              if (error) rejectWrite(error);
              else resolveWrite();
            });
          });
        },
        close() {
          socket.end();
          socket.destroy();
        },
      });
    });
  });
}

class ReplyReader {
  private buffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private readonly stream: SmtpStream;

  constructor(stream: SmtpStream) {
    this.stream = stream;
  }

  async read(): Promise<{ code: number; text: string }> {
    const texts: string[] = [];
    while (true) {
      const line = await this.readLine();
      const match = /^(\d{3})(?:([ -])(.*))?$/.exec(line);
      if (!match?.[1]) throw new Error("Invalid SMTP response");
      texts.push(match[3] ?? "");
      if (match[2] !== "-") {
        return { code: Number(match[1]), text: texts.join(" ") };
      }
    }
  }

  private async readLine(): Promise<string> {
    while (true) {
      const newline = indexOfCrlf(this.buffer);
      if (newline >= 0) {
        const line = new TextDecoder().decode(this.buffer.subarray(0, newline));
        this.buffer = this.buffer.subarray(newline + 2);
        return line;
      }
      const chunk = await this.stream.read();
      if (!chunk) throw new Error("SMTP connection closed");
      if (chunk.byteLength === 0) continue;
      this.buffer = concatBytes(this.buffer, chunk);
    }
  }
}

async function command(
  stream: SmtpStream,
  reader: ReplyReader,
  line: string,
  codes: readonly number[],
  step: string,
) {
  await stream.write(`${line}\r\n`);
  return expectReply(reader, codes, step);
}

async function expectReply(
  reader: ReplyReader,
  codes: readonly number[],
  step: string,
) {
  const reply = await reader.read();
  if (!codes.includes(reply.code)) {
    throw new Error(`SMTP ${reply.code} ${reply.text} during ${step}`.trim());
  }
  return reply;
}

function base64(value: string) {
  return encodeUtf8Base64(value);
}

function indexOfCrlf(bytes: Uint8Array): number {
  for (let index = 0; index < bytes.length - 1; index += 1) {
    if (bytes[index] === 13 && bytes[index + 1] === 10) return index;
  }
  return -1;
}

function concatBytes(left: Uint8Array<ArrayBufferLike>, right: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike> {
  const combined = new Uint8Array(left.length + right.length);
  combined.set(left, 0);
  combined.set(right, left.length);
  return combined;
}
