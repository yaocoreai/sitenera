import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { before, describe, it } from "node:test";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

type PathModules = {
  redirectPathError: (value: string, max: number, lengthMessage: string, retained?: string) => string | undefined;
  REDIRECT_FROM_PATH_MAX_LENGTH: number;
  siteFilePathError: (path: string) => string | undefined;
};

describe("edited public paths", () => {
  const lengthMessage = "Source path must be 686 characters or fewer";
  let mods: PathModules;

  before(async () => {
    mods = await loadPathModules();
  });

  it("accepts a slash or a path that starts with a slash", async () => {
    const { redirectError, siteFilePathError } = await load();
    for (const path of ["/", "/aaa", "/aa-aa/dsfsd/fdsf", " /aaa ", "/aaa/", "//aaa"]) {
      assert.equal(redirectError(path), undefined, path);
      assert.equal(siteFilePathError(path), undefined, path);
    }
  });

  it("rejects a path that does not start with a slash", async () => {
    const { redirectError, siteFilePathError } = await load();
    for (const path of ["aaa", " aaa", "aaa/bbb", "robots.txt"]) {
      assert.equal(redirectError(path), "Path must start with /", path);
      assert.equal(siteFilePathError(path), "Path must start with /", path);
    }
    assert.equal(redirectError("aaa", "/aaa"), "Path must start with /");
  });

  it("keeps the other path rules after the leading slash", async () => {
    const { redirectError, siteFilePathError, max } = await load();
    assert.equal(siteFilePathError("/sitemap.xml"), "This path is reserved for a Web-generated document");
    assert.match(redirectError("/hello world") ?? "", /English letters/);
    assert.match(siteFilePathError("/hello_world") ?? "", /English letters/);
    assert.equal(redirectError(`/${"a".repeat(max)}`), lengthMessage);
  });

  function load() {
    const max = mods.REDIRECT_FROM_PATH_MAX_LENGTH;
    return {
      max,
      siteFilePathError: mods.siteFilePathError,
      redirectError: (value: string, retained?: string) => mods.redirectPathError(value, max, lengthMessage, retained),
    };
  }
});

async function loadPathModules(): Promise<PathModules> {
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
    const [redirects, files] = await Promise.all([
      server.ssrLoadModule("/features/cms/redirects/lib/redirect.ts"),
      server.ssrLoadModule("/features/cms/files/lib/site-file.ts"),
    ]);
    return {
      redirectPathError: redirects.redirectPathError,
      REDIRECT_FROM_PATH_MAX_LENGTH: redirects.REDIRECT_FROM_PATH_MAX_LENGTH,
      siteFilePathError: files.siteFilePathError,
    };
  } finally {
    await server.close();
  }
}
