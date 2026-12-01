import { DatabaseConstraintError } from "@platform/database/error.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { JsonEnvelope } from "@platform/http/error-response.ts";
import { resolveRemoteBridgeConfig } from "@platform/remote/env.ts";
import {
  type BridgeBinaryCall,
  type BridgeCall,
  type BridgeConstraintPayload,
  type BridgeErrorPayload,
  type BridgePingRequest,
  type BridgeStorageObjectMeta,
  HEADER_BRIDGE_META,
  HEADER_CONTENT_SHA256,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  HEADER_STORAGE_META,
  HEADER_TIMESTAMP,
  INTERNAL_BRIDGE_PATH,
} from "@platform/remote/contracts.ts";
import {
  decodeBridgeHeaderJson,
  encodeBridgeHeaderJson,
  buildCanonicalPayload,
} from "@platform/remote/signature.ts";

export { packCapabilityCall } from "@platform/remote/contracts.ts";

type BridgeSigner = {
  sha256(bytes: Uint8Array): Promise<string>;
  sign(message: string): Promise<string>;
};

let bridgeSignerFactory: ((opsKey: string) => Promise<BridgeSigner>) | undefined;

export function registerBridgeSigner(factory: (opsKey: string) => Promise<BridgeSigner>) {
  bridgeSignerFactory = factory;
}

function bridgeSigner(opsKey: string) {
  if (!bridgeSignerFactory) throw new Error("Bridge signer is not registered");
  return bridgeSignerFactory(opsKey);
}

const BRIDGE_METHOD = "POST";

async function postBridge(
  environment: Readonly<Record<string, unknown>>,
  options?: Readonly<{
    bodyBytes?: Uint8Array;
    contentType?: string;
    metaHeader?: string;
    headers?: Readonly<Record<string, string>>;
  }>,
): Promise<Response> {
  const config = resolveRemoteBridgeConfig(environment);
  const bodyBytes = options?.bodyBytes ?? new Uint8Array(0);
  const timestamp = String(Date.now());
  const nonce = crypto.randomUUID();
  const signer = await bridgeSigner(config.opsKey);
  const contentSha256 = await signer.sha256(bodyBytes);
  const signature = await signer.sign(
    buildCanonicalPayload({
      method: BRIDGE_METHOD,
      path: INTERNAL_BRIDGE_PATH,
      timestamp,
      nonce,
      contentSha256,
      ...(options?.metaHeader !== undefined ? { metaHeader: options.metaHeader } : {}),
    }),
  );

  const headers: Record<string, string> = {
    ...(options?.headers ?? {}),
    "content-type": options?.contentType ?? "application/json",
    [HEADER_TIMESTAMP]: timestamp,
    [HEADER_NONCE]: nonce,
    [HEADER_CONTENT_SHA256]: contentSha256,
    [HEADER_SIGNATURE]: signature,
  };
  if (options?.metaHeader !== undefined) {
    headers[HEADER_BRIDGE_META] = options.metaHeader;
  }

  return config.fetchImpl(`${config.origin}${INTERNAL_BRIDGE_PATH}`, {
    method: BRIDGE_METHOD,
    headers,
    body: bodyBytes as unknown as BodyInit,
  });
}

export async function callRemoteJson<T>(
  environment: Readonly<Record<string, unknown>>,
  payload: BridgeCall | BridgePingRequest,
): Promise<T> {
  const bodyBytes = new TextEncoder().encode(JSON.stringify(payload));
  const response = await postBridge(environment, {
    bodyBytes,
    contentType: "application/json",
  });
  return parseBridgeResponse<T>(response);
}

export async function callRemoteBinaryUpload<T>(
  environment: Readonly<Record<string, unknown>>,
  meta: BridgeBinaryCall,
  bodyBytes: Uint8Array,
): Promise<T> {
  const response = await postBridge(environment, {
    bodyBytes,
    contentType: "application/octet-stream",
    metaHeader: encodeBridgeHeaderJson(meta),
  });
  return parseBridgeResponse<T>(response);
}

export async function callRemoteBinaryDownload(
  environment: Readonly<Record<string, unknown>>,
  meta: BridgeBinaryCall,
): Promise<{ body: ReadableStream<Uint8Array> | null; meta: BridgeStorageObjectMeta } | null> {
  const response = await postBridge(environment, {
    bodyBytes: new Uint8Array(0),
    contentType: "application/octet-stream",
    metaHeader: encodeBridgeHeaderJson(meta),
  });

  if (response.status === 204) {
    return null;
  }
  if (!response.ok) {
    await throwBridgeResponseError(response);
  }

  const rawStorageMeta = response.headers.get(HEADER_STORAGE_META);
  const storageMeta = rawStorageMeta
    ? decodeBridgeHeaderJson<BridgeStorageObjectMeta>(rawStorageMeta)
    : {};
  if (storageMeta.body === null) {
    await response.body?.cancel();
    return { body: null, meta: storageMeta };
  }

  return { body: response.body ?? emptyByteStream(), meta: storageMeta };
}

function emptyByteStream() {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

async function parseBridgeResponse<T>(response: Response): Promise<T> {
  const envelope = await readBridgeEnvelope(response);
  if (envelope.error) throw reconstructBridgeError(toBridgeErrorPayload(envelope.error), response.status, envelope.meta.requestId);
  if (!response.ok) throw new Error(`Remote bridge request failed with HTTP ${response.status}`);
  return envelope.data as T;
}

async function readBridgeEnvelope(response: Response): Promise<JsonEnvelope> {
  const value: unknown = await response.json().catch(() => undefined);
  if (!isRecord(value) || !Object.hasOwn(value, "data") || !isRecord(value.meta) || typeof value.meta.requestId !== "string"
    || !(value.error === null || (isRecord(value.error) && typeof value.error.code === "string" && typeof value.error.message === "string"))) {
    throw new Error(`Invalid remote bridge response (HTTP ${response.status})`);
  }
  return value as JsonEnvelope;
}

async function throwBridgeResponseError(response: Response): Promise<never> {
  const envelope = await readBridgeEnvelope(response);
  if (envelope.error) throw reconstructBridgeError(toBridgeErrorPayload(envelope.error), response.status, envelope.meta.requestId);
  throw new Error(`Remote bridge request failed with HTTP ${response.status}`);
}

function toBridgeErrorPayload(error: NonNullable<JsonEnvelope["error"]>): BridgeErrorPayload {
  const details = isRecord(error.details) ? error.details : undefined;
  return {
    ...error,
    ...(typeof details?.name === "string" ? { name: details.name } : {}),
    ...(error.code === "database_constraint_error" && isRecord(details?.constraint) ? { constraint: details.constraint as BridgeConstraintPayload } : {}),
  };
}

function reconstructBridgeError(
  error: BridgeErrorPayload,
  status: number,
  requestId?: string,
): Error {
  if (error.constraint) {
    return new DatabaseConstraintError(
      error.constraint.kind,
      error.constraint.table,
      error.constraint.columns,
      error.constraint.constraint,
    );
  }
  const details = isRecord(error.details) ? error.details : undefined;
  const failureStatus = status >= 400 && status <= 599 ? status : 500;
  if (!error.name || error.name === "ServiceFailure") {
    const failure = details && "failure" in details ? details.failure : undefined;
    return new ServiceFailure({
      status: failureStatus,
      code: error.code,
      message: error.message,
      ...(requestId ? { requestId } : {}),
      ...(failure !== undefined ? { details: failure } : {}),
    });
  }
  const reconstructed = new Error(error.message);
  if (error.name) reconstructed.name = error.name;
  if (details) {
    for (const [key, value] of Object.entries(details)) {
      if (key === "name" || key === "message" || key === "stack") continue;
      Object.defineProperty(reconstructed, key, { value, enumerable: true, configurable: true });
    }
  }
  return reconstructed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

