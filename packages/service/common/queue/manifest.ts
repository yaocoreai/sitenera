import type { BackgroundDefinitions } from "./definitions.ts";

export type BackgroundDefinitionKind =
  "queue" | "job" | "event" | "subscriber" | "schedule";
export type BackgroundDefinitionManifestEntry = Readonly<{
  kind: BackgroundDefinitionKind;
  key: string;
  revision: number;
  checksum: string;
  definition: Readonly<Record<string, unknown>>;
}>;

export type BackgroundRuntimeManifestEntry = Omit<
  BackgroundDefinitionManifestEntry,
  "checksum"
>;

export function createRuntimeManifest(
  definitions: BackgroundDefinitions,
): readonly BackgroundRuntimeManifestEntry[] {
  return [
    ...[...definitions.queues.values()].map((item) =>
      entry("queue", item.key, item.revision, {
        transport: item.transport,
      }),
    ),
    ...[...definitions.jobs.values()].map((item) =>
      entry("job", item.key, item.revision, {
        delivery: item.delivery,
        defaultQueueKey: item.defaultQueueKey,
        payloadVersion: item.payloadVersion,
        ...compatibleVersionMetadata(Object.keys(item.compatiblePayloads ?? {}).map(Number)),
        maxAttempts: item.maxAttempts,
        replaySafety: item.replaySafety,
      }),
    ),
    ...[...definitions.events.values()].map((item) =>
      entry("event", item.key, item.version, {
        version: item.version,
        delivery: item.delivery,
        ...compatibleVersionMetadata(
          Object.keys(item.compatiblePayloads ?? {}).map(Number).filter((version) => version < item.version),
        ),
        ...(item.maxSubscriberAttempts === undefined ? {} : { maxSubscriberAttempts: item.maxSubscriberAttempts }),
      }),
    ),
    ...[...definitions.subscribers.values()].map((item) =>
      entry("subscriber", item.key, item.revision, {
        eventKey: item.event.key,
        eventVersion: item.event.version,
        maxAttempts: item.maxAttempts,
        replaySafety: item.replaySafety,
      }),
    ),
    ...[...definitions.schedules.values()].map((item) =>
      entry("schedule", item.key, item.revision, {
        cron: item.cron,
        replaySafety: item.replaySafety,
      }),
    ),
  ];
}

function compatibleVersionMetadata(versions: number[]) {
  return versions.length ? { compatiblePayloadVersions: versions.sort((a, b) => a - b) } : {};
}

export async function createBackgroundDefinitionManifest(
  definitions: BackgroundDefinitions,
): Promise<readonly BackgroundDefinitionManifestEntry[]> {
  const inputs = [...createRuntimeManifest(definitions)];
  return Promise.all(
    inputs
      .sort((a, b) => `${a.kind}:${a.key}`.localeCompare(`${b.kind}:${b.key}`))
      .map(async (item) => ({
        ...item,
        checksum: await sha256(JSON.stringify(item.definition)),
      })),
  );
}

function entry(
  kind: BackgroundDefinitionKind,
  key: string,
  revision: number | undefined,
  definition: Readonly<Record<string, unknown>>,
) {
  return { kind, key, revision: revision ?? 1, definition };
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
