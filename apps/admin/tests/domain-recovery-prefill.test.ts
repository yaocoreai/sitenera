import assert from "node:assert/strict";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import test from "node:test";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

test("recovery switch follows the saved alias and target state", async () => {
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("http://localhost:3000") },
  });
  try {
    const mod = await server.ssrLoadModule("/features/cms/domains/lib/domain.ts");
    const alias = { id: "old", canonicalPolicy: "alias", redirectStatusCode: 301, redirectTo: "https://new.example${path}" };
    const target = { id: "new", host: "new.example", canonicalPolicy: "independent", recoveryEnabled: false };
    assert.equal(mod.getDomainRedirectError({ ...alias, redirectTo: "https://new.example/" + "\u65c5".repeat(226) }), "Enter a shorter redirect URL");
    assert.equal(mod.getDomainRedirectError({ ...alias, redirectTo: "https://new_site.example" }), "Invalid redirect template");
    assert.equal(mod.domainPreview({ ...alias, redirectTo: "https://NEW.example./ja${path}" })[1][1], "https://new.example/ja/products");
    assert.equal(mod.canRecover(alias, [target]), true);
    assert.equal(mod.canRecover({ ...alias, redirectStatusCode: 302 }, [target]), false);
    assert.equal(mod.canRecover(alias, [{ ...target, recoveryEnabled: true }]), false);
    assert.equal(mod.canRecover(alias, []), false);
  } finally {
    await server.close();
  }
});
