import assert from "node:assert/strict";
import test from "node:test";

import { readPublicJson } from "../src/api/http/public-json.ts";
import { resolveInstallationRouteState } from "../src/app/installation/route.ts";
import { reloadInstallStatus } from "../src/features/install/hooks/use-install-status.ts";

const installed = {
  installed: true,
  skipLogin: false,
  entered: false,
  authReady: true,
  failed: false,
} as const;

test("a stalled installation response times out and can be retried", async (t) => {
  const deadline = new AbortController();
  const retryDeadline = new AbortController();
  const signals = [deadline.signal, retryDeadline.signal];
  t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    assert.equal(milliseconds, 20_000);
    return signals.shift()!;
  });
  t.mock.method(globalThis, "fetch", async (_url: URL, options: RequestInit) => {
    if (options.signal === retryDeadline.signal) {
      return Response.json({ data: { installed: true, skipLogin: false, ops: false } });
    }
    assert.equal(options.signal, deadline.signal);
    return new Response(new ReadableStream({
      start(controller) {
        deadline.signal.addEventListener("abort", () => controller.error(deadline.signal.reason), { once: true });
      },
    }));
  });
  const pending = reloadInstallStatus();
  assert.equal(reloadInstallStatus(), pending);
  await Promise.resolve();
  deadline.abort(new DOMException("Timed out", "TimeoutError"));
  await assert.rejects(pending, /The service took too long to respond/);
  assert.equal((await reloadInstallStatus()).installed, true);
});

test("an invalid installation response uses the English fallback", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>Upstream error</html>", { status: 502 }));
  await assert.rejects(
    readPublicJson("public/install/status"),
    { message: "The service returned an invalid response." },
  );
});

test("closed skip-login sends an anonymous console to the login page", () => {
  assert.deepEqual(
    resolveInstallationRouteState({ ...installed, pathname: "/dashboard" }),
    { type: "redirect", target: "/login?redirect=%2Fdashboard" },
  );
  assert.deepEqual(
    resolveInstallationRouteState({
      ...installed,
      pathname: "/cms/files/",
      search: "page=2",
    }),
    { type: "redirect", target: "/login?redirect=%2Fcms%2Ffiles%3Fpage%3D2" },
  );
});

test("closed skip-login waits for session recovery before leaving the console", () => {
  assert.deepEqual(
    resolveInstallationRouteState({ ...installed, authReady: false, pathname: "/dashboard" }),
    { type: "loading" },
  );
  assert.deepEqual(
    resolveInstallationRouteState({ ...installed, entered: true, pathname: "/dashboard" }),
    { type: "content" },
  );
  assert.deepEqual(
    resolveInstallationRouteState({ ...installed, pathname: "/login" }),
    { type: "content" },
  );
});

test("open skip-login waits for a session before mounting protected queries", () => {
  assert.deepEqual(
    resolveInstallationRouteState({
      ...installed,
      skipLogin: true,
      authReady: false,
      pathname: "/dashboard",
    }),
    { type: "loading" },
  );
  assert.deepEqual(
    resolveInstallationRouteState({
      ...installed,
      skipLogin: true,
      entered: true,
      pathname: "/login",
    }),
    { type: "redirect", target: "/dashboard" },
  );
});
