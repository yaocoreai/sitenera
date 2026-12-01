import type { PublicChallengeScene, ThemeChallengeResult } from "./api.ts";

export type { PublicChallengeScene, ThemeChallengeOutcome, ThemeChallengeResult } from "./api.ts";

const activeChallenges = new WeakMap<HTMLElement, AbortController>();

export function cancelSliderChallenge(host: HTMLElement) {
  activeChallenges.get(host)?.abort();
}

export async function openSliderChallenge(
  host: HTMLElement,
  input: Readonly<{ scene: PublicChallengeScene; operationId: string; anchor?: HTMLElement }>,
): Promise<ThemeChallengeResult> {
  cancelSliderChallenge(host);
  const controller = new AbortController();
  const { signal } = controller;
  activeChallenges.set(host, controller);
  try {
    await ensureReactRefreshPreamble();
    if (signal.aborted) return { ticket: "", outcome: "cancelled" };
    const { mountSliderChallenge } = await import("./mount.tsx");
    return await mountSliderChallenge(host, input, signal);
  } catch {
    return { ticket: "", outcome: signal.aborted ? "cancelled" : "unavailable" };
  } finally {
    if (activeChallenges.get(host) === controller) activeChallenges.delete(host);
  }
}

async function ensureReactRefreshPreamble() {
  if (!import.meta.env?.DEV) return;
  const host = window as RefreshWindow;
  if (host.$RefreshReg$) return;
  const refreshPath = "/@react-refresh";
  const runtime = await import(/* @vite-ignore */ refreshPath) as RefreshRuntimeModule;
  const inject = runtime.injectIntoGlobalHook ?? runtime.default?.injectIntoGlobalHook;
  if (!inject) return;
  inject(window);
  host.$RefreshReg$ = () => {};
  host.$RefreshSig$ = () => (type) => type;
  host.__vite_plugin_react_preamble_installed__ = true;
}

type RefreshWindow = Window & {
  $RefreshReg$?: (type: unknown, id: string) => void;
  $RefreshSig$?: () => (type: unknown) => unknown;
  __vite_plugin_react_preamble_installed__?: boolean;
};

type RefreshRuntimeModule = {
  injectIntoGlobalHook?: (target: Window) => void;
  default?: { injectIntoGlobalHook?: (target: Window) => void };
};
