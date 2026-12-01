import type { Database } from "@platform/capability/contracts.ts";
import { translationLocaleGenerationKey } from "@platform/http/cache-control.ts";

type Release = Readonly<{ locale: string; generation: string; sequence: number }>;
type Publication = Release & Readonly<{ applied: boolean; nextWriteAt: number }>;
type PublicationStorage = Readonly<{
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}>;
type Namespace = Readonly<{
  idFromName(locale: string): unknown;
  get(id: unknown): { fetch(address: string, options: RequestInit): Promise<Response> };
}>;

const storageKey = "publication";
const publicationAddress = "https://translation-publication.internal/";
const writeIntervalMs = 1_100;
const retryIntervalMs = 5_000;

export async function publishWorkersTranslationRelease(environment: Readonly<Record<string, unknown>>, database: Database, language: string, generation: string) {
  const namespace = environment.TRANSLATION_PUBLICATION as Namespace | undefined;
  if (typeof namespace?.idFromName !== "function" || typeof namespace.get !== "function") throw new Error("TRANSLATION_PUBLICATION binding is not configured");
  const { normalizeTranslationLocale, readCmsTranslationReleaseSequence } = await import("@service/common/translation/service.ts");
  const locale = normalizeTranslationLocale(language);
  const sequence = await readCmsTranslationReleaseSequence(database, locale, generation);
  if (sequence === undefined) throw new Error("Translation release was not captured");
  const response = await namespace.get(namespace.idFromName(locale)).fetch(publicationAddress, {
    method: "POST", body: JSON.stringify({ locale, generation, sequence } satisfies Release),
  });
  if (response.status === 204) return "published";
  if (response.status === 202) return "pending";
  if (response.status === 409) return "superseded";
  throw new Error(`Translation release publication failed: ${response.status}`);
}

export class TranslationPublicationDurableObject {
  private gate = Promise.resolve();
  private readonly storage: PublicationStorage;
  private readonly cache: { put(key: string, value: string): Promise<void> };

  constructor(state: { storage: PublicationStorage }, environment: { SERVICE_CACHE: { put(key: string, value: string): Promise<void> } }) {
    this.storage = state.storage;
    this.cache = environment.SERVICE_CACHE;
  }

  async fetch(request: Request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
    const release = await request.json().catch(() => undefined) as Release | undefined;
    if (!release || typeof release.locale !== "string" || !/^[a-z0-9-]{1,32}$/.test(release.locale) ||
      !Number.isSafeInteger(release.sequence) || release.sequence <= 0 ||
      !(await import("@service/common/translation/service.ts")).isTranslationRelease(release.generation)) {
      return new Response(null, { status: 400 });
    }
    return this.exclusive(async () => {
      const previous = await this.storage.get<Publication>(storageKey);
      if (previous && (previous.locale !== release.locale || previous.sequence > release.sequence ||
        (previous.sequence === release.sequence && previous.generation !== release.generation))) {
        return new Response(null, { status: 409 });
      }
      const publication = previous?.sequence === release.sequence ? previous : {
        locale: release.locale, generation: release.generation, sequence: release.sequence, applied: false, nextWriteAt: previous?.nextWriteAt ?? 0,
      };
      if (publication !== previous) {
        await this.storage.setAlarm(Math.max(Date.now() + writeIntervalMs, publication.nextWriteAt));
        await this.storage.put(storageKey, publication);
      }
      return new Response(null, { status: await this.write(publication) ? 204 : 202 });
    });
  }

  async alarm() {
    await this.exclusive(async () => {
      const publication = await this.storage.get<Publication>(storageKey);
      if (publication) await this.write(publication);
    });
  }

  private async write(publication: Publication) {
    if (publication.applied) return true;
    const now = Date.now();
    if (publication.nextWriteAt > now) {
      await this.storage.setAlarm(publication.nextWriteAt);
      return false;
    }
    const attempt = { ...publication, nextWriteAt: now + retryIntervalMs };
    await this.storage.setAlarm(attempt.nextWriteAt);
    await this.storage.put(storageKey, attempt);
    try {
      await this.cache.put(translationLocaleGenerationKey(attempt.locale), attempt.generation);
    } catch {
      return false;
    }
    await this.storage.put(storageKey, { ...attempt, applied: true, nextWriteAt: Date.now() + writeIntervalMs });
    await this.storage.deleteAlarm();
    return true;
  }

  private exclusive<T>(run: () => Promise<T>) {
    const task = this.gate.then(run);
    this.gate = task.then(() => undefined, () => undefined);
    return task;
  }
}
