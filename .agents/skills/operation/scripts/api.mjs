import { openAsBlob } from "node:fs";
import { open, readFile, unlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";

const skill = new URL("../", import.meta.url);
const catalogUrl = new URL("generated/admin-openapi.json", skill);
const deadline = 60_000;
const help = `Usage:
  api.mjs list [search]
  api.mjs describe <operation-id | 'METHOD /_/admin/path'>
  api.mjs guide <dev|prod> [slug]
  api.mjs ticket <dev|prod> <request.json|->
  api.mjs call <dev|prod> <operation-id | 'METHOD /_/admin/path'> [request.json|-] [output-file]`;

function print(value) {
  console.log(JSON.stringify(value, null, 2));
}

async function operations() {
  const document = JSON.parse(await readFile(catalogUrl, "utf8").catch((error) => {
    if (error.code === "ENOENT") throw new Error("Generate the Admin OpenAPI document as described in SKILL.md.");
    throw error;
  }));
  return Object.entries(document.paths).flatMap(([path, methods]) => {
    if (!/^\/_\/admin\/(?:[a-z0-9-]+\/)*[a-z0-9-]+$/.test(path)) return [];
    return Object.entries(methods)
      .filter(([method, operation]) => /^(get|post|put|patch|delete|head|options)$/.test(method) && typeof operation.operationId === "string")
      .map(([method, operation]) => ({ ...operation, method: method.toUpperCase(), path }));
  });
}

async function operationFor(name) {
  if (!name) throw new Error(help);
  const operation = (await operations()).find(({ operationId, method, path }) =>
    name === operationId || name === `${method} ${path}`);
  if (!operation) throw new Error("Operation is absent from the Admin OpenAPI document. Check the name or refresh the catalog.");
  return operation;
}

async function environment(mode) {
  if (mode !== "dev" && mode !== "prod") throw new Error(help);
  const name = mode === "dev" ? ".env.local" : ".env";
  const contents = await readFile(new URL(name, skill), "utf8").catch((error) => {
    if (error.code === "ENOENT") throw new Error(`Missing ${name} in the operation skill.`);
    throw error;
  });
  const entries = new Map();
  for (const line of contents.split(/\r?\n/)) {
    if (line.trimStart().startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals >= 0) entries.set(line.slice(0, equals).trim(), line.slice(equals + 1).trim());
  }
  return { name, entries };
}

function configuredUrl(env, key, pathname) {
  const raw = env.entries.get(key);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Missing or invalid ${key} in ${env.name}.`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== (pathname || "/") || raw.includes("?") || raw.includes("#") ||
      (!pathname && raw.endsWith("/"))) {
    throw new Error(`Invalid ${key} in ${env.name}.`);
  }
  return url;
}

function token(env) {
  const value = env.entries.get("AGENT_TOKEN");
  if (!/^agt-\S+$/.test(value ?? "")) throw new Error(`Missing or invalid AGENT_TOKEN in ${env.name}.`);
  return value;
}

async function guide(mode, slug) {
  if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error("Invalid guide slug.");
  const env = await environment(mode);
  const index = configuredUrl(env, "ADMIN_DOCS_URL", "/llms.txt");
  const url = slug ? new URL(`/llms/${slug}.txt`, index) : index;
  const headers = mode === "prod" ? { Authorization: `Bearer ${token(env)}` } : {};
  const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(deadline) });
  if (response.status !== 200 || !response.body ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "text/plain") {
    await response.body?.cancel();
    throw new Error(`Admin guide returned HTTP ${response.status} or was not plain text.`);
  }
  await pipeline(Readable.fromWeb(response.body), process.stdout, { end: false });
}

function record(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be a JSON object.`);
  return value;
}

function scalar(value, name) {
  if (!["string", "number", "boolean"].includes(typeof value)) throw new Error(`${name} must be a string, number, or boolean.`);
  return String(value);
}

async function readInput(file) {
  if (!file) return {};
  if (file !== "-") return parseInput(await readFile(file, "utf8"));
  let contents = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) contents += chunk;
  return parseInput(contents);
}

function parseInput(contents) {
  return record(JSON.parse(contents, (key, value) => {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error(`Request number is outside the supported range: ${key}.`);
    }
    return value;
  }), "Request");
}

async function requestBody(operation, request, headers) {
  const { body, multipart, rawFile } = request;
  const supplied = [body, multipart, rawFile].filter((value) => value !== undefined).length;
  if (supplied > 1) throw new Error("Use only one of body, multipart, or rawFile.");
  if (!supplied) return undefined;
  const content = operation.requestBody?.content ?? {};
  if (body !== undefined && Object.hasOwn(content, "application/json")) {
    headers.set("Content-Type", "application/json");
    return JSON.stringify(body);
  }
  if (multipart !== undefined && Object.hasOwn(content, "multipart/form-data")) {
    const form = new FormData();
    const { fields = {}, files = [] } = record(multipart, "multipart");
    for (const [name, value] of Object.entries(record(fields, "multipart.fields"))) {
      for (const item of Array.isArray(value) ? value : [value]) form.append(name, scalar(item, name));
    }
    if (!Array.isArray(files)) throw new Error("multipart.files must be an array.");
    for (const file of files) {
      const { field, path, name, type } = record(file, "multipart file");
      if (typeof field !== "string" || typeof path !== "string") throw new Error("Multipart files require field and path.");
      form.append(field, await openAsBlob(path, { type }), name ?? path.split(/[\\/]/).at(-1));
    }
    return form;
  }
  if (typeof rawFile === "string" && Object.hasOwn(content, "application/octet-stream")) {
    headers.set("Content-Type", "application/octet-stream");
    return await openAsBlob(rawFile);
  }
  throw new Error("The selected body format is absent from the operation contract.");
}

function trackAiStream() {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let last = "";
  function observe(text) {
    const lines = (pending + text).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (line.trim()) last = line;
    }
  }
  return {
    async *track(chunks) {
      for await (const chunk of chunks) {
        observe(decoder.write(chunk));
        yield chunk;
      }
      observe(decoder.end());
    },
    assertComplete() {
      let terminal;
      try {
        terminal = JSON.parse(pending.trim() || last.trim());
      } catch {
        throw new Error("The AI stream ended without a valid completion event.");
      }
      if (terminal?.type === "error") throw new Error("The AI stream reported an error event.");
      if (terminal?.type !== "done" || typeof terminal.output !== "string") {
        throw new Error("The AI stream ended without a valid completion event.");
      }
      if (terminal.incomplete === true) throw new Error("The AI stream returned an incomplete result.");
    },
  };
}

async function printIssuedTicket(response, mediaType) {
  const invalid = "Service did not return a valid, unexpired assistant ticket.";
  if (response.status !== 200 || mediaType !== "application/json") {
    await response.body?.cancel();
    throw new Error(invalid);
  }
  const payload = await response.json().catch(() => null);
  const { ticket, expiresAt } = payload?.data ?? {};
  const expiration = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
  const responseTime = Date.parse(response.headers.get("date") ?? "");
  if (payload?.error != null || typeof ticket !== "string" || !/^abt-\S+$/.test(ticket) ||
      !(expiration > (Number.isFinite(responseTime) ? responseTime : Date.now()))) {
    throw new Error(invalid);
  }
  print(payload);
}

async function call(mode, name, inputFile, outputFile, expectTicket = false) {
  const operation = await operationFor(name);
  const env = await environment(mode);
  const url = new URL(operation.path, configuredUrl(env, "SITENERA_ORIGIN", ""));
  const request = await readInput(inputFile);
  const headers = new Headers({ Authorization: `Bearer ${token(env)}` });
  for (const key of Object.keys(request)) {
    if (!["query", "headers", "body", "multipart", "rawFile", "timeoutMs"].includes(key)) throw new Error(`Unknown request field: ${key}.`);
  }
  const timeoutMs = request.timeoutMs === undefined ? deadline : request.timeoutMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new Error("timeoutMs must be an integer from 1 to 2147483647.");
  }
  const parameters = operation.parameters ?? [];
  for (const [key, value] of Object.entries(record(request.query ?? {}, "query"))) {
    if (!parameters.some(({ name, in: part }) => part === "query" && name === key)) throw new Error(`Unknown query parameter: ${key}.`);
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, scalar(item, key));
  }
  for (const [key, value] of Object.entries(record(request.headers ?? {}, "headers"))) {
    const lower = key.toLowerCase();
    if (["authorization", "cookie", "origin", "host", "content-type"].includes(lower) ||
        (lower !== "accept" && !parameters.some(({ name, in: part }) =>
          part === "header" && name.toLowerCase() === lower))) {
      throw new Error(`Unsupported request header: ${key}.`);
    }
    headers.set(key, scalar(value, key));
  }
  const body = await requestBody(operation, request, headers);
  const output = outputFile ? await open(outputFile, "wx", 0o600) : undefined;
  let saved = false;
  try {
    const response = await fetch(url, { method: operation.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      print({ status: response.status, location: response.headers.get("location") });
      if (expectTicket) {
        console.error(`Service redirected the assistant ticket request (HTTP ${response.status}).`);
        process.exitCode = 1;
      }
      return;
    }
    if (!response.ok) {
      console.error(`Service returned HTTP ${response.status}`);
      process.exitCode = 1;
    }
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (expectTicket && response.ok) return await printIssuedTicket(response, mediaType);
    const aiStream = response.ok && operation.path.startsWith("/_/admin/ai/") && mediaType === "application/x-ndjson"
      ? trackAiStream()
      : undefined;
    if (response.body) {
      const destination = response.ok && output ? output.createWriteStream() : process.stdout;
      const stream = Readable.fromWeb(response.body);
      const stages = aiStream ? [stream, aiStream.track, destination] : [stream, destination];
      await pipeline(stages, { end: destination !== process.stdout });
      saved = destination !== process.stdout;
    }
    aiStream?.assertComplete();
  } finally {
    if (output) {
      await output.close();
      if (!saved) await unlink(outputFile);
    }
  }
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "list" && args.length <= 1) {
    const search = args[0]?.toLowerCase();
    print((await operations()).map(({ operationId, method, path }) => ({ operationId, method, path }))
      .filter((entry) => !search || Object.values(entry).some((value) => value.toLowerCase().includes(search))));
  } else if (command === "describe" && args.length === 1) {
    print(await operationFor(args[0]));
  } else if (command === "guide" && args.length >= 1 && args.length <= 2) {
    await guide(...args);
  } else if (command === "ticket" && args.length === 2) {
    await call(args[0], "post_admin_admin-assistant_ticket", args[1], undefined, true);
  } else if (command === "call" && args.length >= 2 && args.length <= 4) {
    await call(...args);
  } else if (command === "--help") {
    console.log(help);
  } else {
    throw new Error(help);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
