import { useEffect, useRef, useState, type ReactNode } from "react";
import { cmsWarmApi, type WarmTarget } from "@admin/api/modules/cms-warm";
import { t, msg } from "@admin/common/i18n";
import { languageDisplayLabel } from "@admin/common/utils/languages";
import { requestWarmDocument, type WarmDocumentResult } from "./request-document";
import { HealthScoreRing } from "../components/health-score-ring";

export type WarmPage = { id: string; path: string };
export type WarmScope = { pages: readonly WarmPage[]; locale?: string; preparePayload?: boolean } | { pages?: never; locale?: string; preparePayload?: never };
type Result = Pick<WarmTarget, "url" | "locale"> & {
  reason: string | null;
  document?: WarmDocumentResult;
};

const documentFailure = {
  http: msg("The page returned an unsuccessful HTTP status"),
  content_type: msg("The response was not an HTML document"),
  timeout: msg("The HTML request timed out"),
  network: msg("The HTML request failed"),
};
type WarmRun = {
  total: number;
  active: WarmTarget[];
  completed: number;
  succeeded: Record<string, number>;
  failures: Result[];
  recent: Result[];
  running: boolean;
  error?: string;
  stopped?: boolean;
};

export const idleWarmRun: WarmRun = { total: 0, active: [], completed: 0, succeeded: {}, failures: [], recent: [], running: false };

export async function planWarmScope(scope: WarmScope, signal: AbortSignal) {
  const targets = new Map<string, WarmTarget>();
  const planningFailures: Result[] = [];
  if (scope.pages) {
    for (const page of scope.pages) {
      try {
        const versions = await cmsWarmApi.targets({
          pageId: page.id,
          locale: scope.locale,
          ...(scope.preparePayload ? { preparePayload: "1" } : {}),
        }, signal);
        if (!versions.length) planningFailures.push({ url: page.path, locale: "", reason: msg("No published page versions") });
        for (const target of versions) targets.set(target.url, target);
      } catch (error) {
        signal.throwIfAborted();
        planningFailures.push({ url: page.path, locale: "", reason: error instanceof Error ? error.message : msg("Request failed") });
      }
    }
  } else {
    for (const target of await cmsWarmApi.targets({ locale: scope.locale }, signal)) targets.set(target.url, target);
  }
  return { targets, planningFailures };
}

export function useWarmRun() {
  const [scope, setScope] = useState<WarmScope>();
  const [run, setRun] = useState(idleWarmRun);

  function start(nextScope: WarmScope) {
    setRun({ ...idleWarmRun, running: true });
    setScope({ ...nextScope });
  }

  const currentRun = useRef<AbortController>(null);
  function stop() {
    currentRun.current?.abort();
    setRun(current => ({ ...current, active: [], running: false, stopped: true }));
  }
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    currentRun.current = controller;
    const { signal } = controller;

    async function visit(target: WarmTarget) {
      setRun(current => ({ ...current, active: [...current.active, target] }));
      let reason: string | null;
      let document: WarmDocumentResult | undefined;
      try {
        document = await requestWarmDocument(target.url, signal);
        reason = document.reason ? documentFailure[document.reason] : null;
      } catch (error) {
        signal.throwIfAborted();
        reason = error instanceof Error ? error.message : msg("Request failed");
      }
      if (signal.aborted) return;
      const result = { ...target, reason, document };
      setRun(current => ({
        ...current,
        active: current.active.filter(item => item.url !== target.url),
        completed: current.completed + 1,
        succeeded: reason ? current.succeeded : {
          ...current.succeeded, [target.locale]: (current.succeeded[target.locale] ?? 0) + 1,
        },
        failures: reason ? [...current.failures, result] : current.failures,
        recent: [result, ...current.recent].slice(0, 20),
      }));
    }

    async function warm(scope: WarmScope) {
      const { targets, planningFailures } = await planWarmScope(scope, signal);
      signal.throwIfAborted();
      setRun(current => ({
        ...current, total: targets.size, failures: planningFailures,
        succeeded: Object.fromEntries([...targets.values()].map(({ locale }) => [locale, 0])),
      }));
      const active = new Set<Promise<void>>();
      let nextStart = performance.now();
      for (const target of targets.values()) {
        if (active.size >= 4) await Promise.race(active);
        const wait = nextStart - performance.now();
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(wait)));
        signal.throwIfAborted();
        nextStart = performance.now() + 500;
        const task = visit(target).finally(() => { active.delete(task); });
        void task.catch(() => {});
        active.add(task);
      }
      await Promise.all(active);
    }

    void warm(scope).then(() => {
      if (!signal.aborted) setRun(current => ({ ...current, running: false }));
    }).catch(error => {
      if (!signal.aborted) setRun(current => ({ ...current, running: false, error: error instanceof Error ? error.message : msg("Request failed") }));
    });
    return () => controller.abort();
  }, [scope]);

  return { scope, run, start, stop };
}

export function WarmReport({ run, started, action, languageCounts }: {
  run: WarmRun;
  started: boolean;
  action?: ReactNode;
  languageCounts: readonly { locale: string; total?: number }[];
}) {
  const progress = run.total ? Math.round(run.completed * 100 / run.total) : null;
  return (
    <div className="mx-auto w-full max-w-xl space-y-6">
      <HealthScoreRing label={t("Warm-up progress")} score={progress} progress={progress}
        progressLabel={t("Warm-up progress")}
        caption={started
          ? t("{completed} of {total} requests completed", { completed: run.completed, total: run.total })
          : t("Ready to warm up")} />
      <section className="space-y-3">
        <div className="flex items-end justify-between gap-3">
          <h2 className="text-2xl font-semibold">{t("Warm-up results")}</h2>
          {action}
        </div>
        {run.error && <p role="alert" className="text-sm text-destructive">{t(run.error)}</p>}
        {started && !run.stopped && !run.total && !run.error && <p className="text-sm text-muted-foreground">
          {t(run.running ? msg("Finding published page versions…") : msg("No published page versions"))}
        </p>}
        {languageCounts.length ? (
          <div className="overflow-hidden rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2 text-left font-medium">{t("Language")}</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">{t("Pages")}</th>
                  {started && <th scope="col" className="px-4 py-2 text-right font-medium">{t("Loaded")}</th>}
                </tr>
              </thead>
              <tbody className="divide-y">
                {languageCounts.map(({ locale, total }) => (
                  <tr key={locale}>
                    <th scope="row" className="px-4 py-3 text-left font-normal">{languageDisplayLabel(locale)}</th>
                    <td className="px-4 py-3 text-right tabular-nums">{total ?? "—"}</td>
                    {started && <td className="px-4 py-3 text-right tabular-nums">
                      {Object.entries(run.succeeded).find(([key]) => key.toLowerCase() === locale)?.[1] ?? "—"}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      {run.failures.length > 0 && <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("Failed requests")}</h2>
        <ul className="divide-y rounded-lg border">
          {run.failures.map(({ url, reason, document }, index) => (
            <li key={`${url}-${index}`} className="break-all px-4 py-3 text-sm">
              {url}<p className="text-destructive">{t(reason ?? "")}</p>
              {document && <DocumentResult result={document} />}
            </li>
          ))}
        </ul>
      </section>}
      {(run.active.length > 0 || run.recent.length > 0) && <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("Recent requests")}</h2>
        <ul className="divide-y rounded-lg border">
          {run.active.map(({ url }) => <li key={url} className="break-all px-4 py-3 text-sm">{t("Pending")} · {url}</li>)}
          {run.recent.map(({ url, reason, document }) => (
            <li key={url} className="break-all px-4 py-3 text-sm">
              {t(reason ? msg("Failed") : msg("Loaded"))} · {url}
              {document && <DocumentResult result={document} />}
            </li>
          ))}
        </ul>
      </section>}
    </div>
  );
}

function DocumentResult({ result }: { result: WarmDocumentResult }) {
  return <p className="text-xs text-muted-foreground">
    {[
      result.status === null ? null : `HTTP ${result.status}`,
      t("{elapsed} ms", { elapsed: result.elapsedMs }),
      result.cache,
    ].filter(Boolean).join(" · ")}
  </p>;
}
