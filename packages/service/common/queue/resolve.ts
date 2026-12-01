import { errorText, log } from "@platform/log/index.ts";

export async function tryResolveBackgroundDefinition<T>(
  kind: string,
  key: string,
  resolve: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await resolve() };
  } catch (error) {
    log.error({ module: kind, feature: "resolve", message: key, error: errorText(error) });
    return { ok: false };
  }
}
