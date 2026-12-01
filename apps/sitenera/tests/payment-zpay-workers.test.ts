import assert from "node:assert/strict";
import { it } from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

it("preserves ZPAY numeric identities inside a Workers runtime", async () => {
  const bundle = await build({ stdin: { contents: `
    import { createZPayDriver } from "@service/common/payment/drivers/zpay.ts";
    export default { async fetch() {
      const driver = createZPayDriver({ accountId: "20220715225121123456789", mode: "live", apiKey: "secret", options: { channel: "alipay", webhookOrigin: "https://shop.example" } }, { fetch: async () => new Response('{"code":1,"pid":20220715225121123456789,"out_trade_no":12345678901234567890123456789012,"trade_no":20160806151343349021,"status":1,"money":"1.00"}') });
      return Response.json(await driver.getOrder("12345678901234567890123456789012"));
    } };
  `, resolveDir: process.cwd(), sourcefile: "zpay-workers-test.ts", loader: "ts" }, bundle: true, write: false, format: "esm", platform: "browser", external: ["node:*", "crypto"], alias: { "@theme": "./packages/theme-lite", "@platform": "./packages/platform", "@service": "./packages/service", "@sitenera": "./apps/sitenera/src" } });
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, compatibilityDate: "2026-08-27", compatibilityFlags: ["nodejs_compat"], script: bundle.outputFiles[0]!.text }));
  try {
    const response = await runtime.dispatchFetch("http://test.local/");
    assert.equal(response.status, 200);
    const result = await response.json() as { pid: string; out_trade_no: string; trade_no: string };
    assert.equal(result.pid, "20220715225121123456789");
    assert.equal(result.out_trade_no, "12345678901234567890123456789012");
    assert.equal(result.trade_no, "20160806151343349021");
  } finally { await runtime.dispose(); }
});
