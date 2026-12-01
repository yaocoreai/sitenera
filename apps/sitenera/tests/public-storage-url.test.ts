import assert from "node:assert/strict";
import test from "node:test";
import { readPublicStorageBase, readR2Upload } from "@platform/environment/read.ts";
import { publishedStorageAddress, rewriteStoredStorageUrl, storageOriginUrl } from "@service/common/storage/public-url.ts";
import { storageSiteContentRequest } from "@sitenera/service/storage-site.ts";

test("OPS renders the target storage base verbatim and dev uses local storage", () => {
  const env = { STORAGE_ORIGIN: "http://localhost:3002", OPS_PUBLIC_STORAGE_BASE: "https://assets.example/path", S3_BUCKET: "default" };
  assert.equal(readPublicStorageBase({ ...env, SERVICE_REMOTE_PROXY: "true" }, "standalone"), "https://assets.example/path");
  assert.equal(readPublicStorageBase({ ...env, SERVICE_REMOTE_PROXY: "true", OPS_PUBLIC_STORAGE_BASE: "" }, "standalone"), undefined);
  assert.equal(readPublicStorageBase({ SERVICE_REMOTE_PROXY: "true", STORAGE_ORIGIN: env.STORAGE_ORIGIN }, "standalone"), undefined);
  assert.equal(readPublicStorageBase(env, "standalone"), "http://localhost:3002/default");
});

test("filesystem storage serves public files through the Node site and preserves Worker and OPS URLs", () => {
  const env = {
    STORAGE_DRIVER: "filesystem", STORAGE_ORIGIN: "https://old-r2.example",
    OPS_PUBLIC_STORAGE_BASE: "https://target.example/storage",
  };
  assert.equal(readPublicStorageBase(env, "standalone"), undefined);
  assert.equal(readPublicStorageBase(env, "container"), undefined);
  assert.equal(readPublicStorageBase(env, "workers"), "https://old-r2.example");
  assert.equal(readPublicStorageBase({ ...env, SERVICE_REMOTE_PROXY: "true" }, "standalone"), env.OPS_PUBLIC_STORAGE_BASE);
});

test("public file addresses use the storage origin", () => {
  assert.equal(readPublicStorageBase({
    STORAGE_ORIGIN: "http://localhost:3002",
    S3_FORCE_PATH_STYLE: "true",
    S3_BUCKET: "default",
  }, "standalone"), "http://localhost:3002/default");
  assert.equal(readPublicStorageBase({
    STORAGE_ORIGIN: "https://files.example",
  }, "workers"), "https://files.example");
  assert.equal(readPublicStorageBase({
    STORAGE_ORIGIN: "https://cdn.example",
    S3_FORCE_PATH_STYLE: "false",
  }, "container"), "https://cdn.example");
  assert.equal(readPublicStorageBase({}, "standalone"), undefined);
  assert.equal(
    storageOriginUrl("http://localhost:3002/default", "08. HomePage IMG/\u5de5\u5382\u6a21\u5757/a.webp"),
    "http://localhost:3002/default/08.%20HomePage%20IMG/%E5%B7%A5%E5%8E%82%E6%A8%A1%E5%9D%97/a.webp",
  );
  assert.equal(
    storageOriginUrl("https://files.example/", "08. HomePage IMG/a.webp"),
    "https://files.example/08.%20HomePage%20IMG/a.webp",
  );
});

test("a copied published address uses the storage origin or the site storage path", () => {
  assert.equal(
    publishedStorageAddress("https://cdn.example/files/default", "08. HomePage IMG/a.webp"),
    "https://cdn.example/files/default/08.%20HomePage%20IMG/a.webp",
  );
  assert.equal(publishedStorageAddress(undefined, "images/cover.jpg"), "/storage/images/cover.jpg");
});

test("a stored site read address is rewritten onto the public storage root", () => {
  const stored = "/_/public/storage/content?deliveryPath=08.+HomePage+IMG%2Fa.webp";
  assert.equal(
    rewriteStoredStorageUrl(stored, "http://localhost:3002/default"),
    "http://localhost:3002/default/08.%20HomePage%20IMG/a.webp",
  );
  assert.equal(rewriteStoredStorageUrl("https://cdn.example/a.webp", "http://localhost:3002/default"), "https://cdn.example/a.webp");
  assert.equal(rewriteStoredStorageUrl(stored, undefined), stored);
});

test("public storage base URLs retain path prefixes and reject ambiguous URLs", () => {
  const base = readPublicStorageBase({ STORAGE_ORIGIN: "https://www.example.com/storage/" }, "workers");
  assert.equal(base, "https://www.example.com/storage");
  assert.equal(storageOriginUrl(base!, "image/new01.png"), "https://www.example.com/storage/image/new01.png");
  assert.equal(readPublicStorageBase({ STORAGE_ORIGIN: "https://cdn.example/files", S3_BUCKET: "default" }, "standalone"), "https://cdn.example/files/default");
  assert.equal(readPublicStorageBase({ STORAGE_ORIGIN: "https://cdn.example/files", S3_FORCE_PATH_STYLE: "false" }, "container"), "https://cdn.example/files");
  for (const value of ["ftp://example.com/storage", "https://user:pass@example.com/storage", "https://example.com/storage?token=secret", "https://example.com/storage#file", "https://example.com/storage?", "https://example.com/storage#"]) {
    assert.throws(() => readPublicStorageBase({ STORAGE_ORIGIN: value }, "workers"), /STORAGE_ORIGIN must be/);
  }
});

test("a site storage path always forwards the publish address to the content read", () => {
  const request = storageSiteContentRequest(new URL("http://www.example.com/storage/02. Adhesive Label/002 Logistics Label/shipping-label-color-2.webp"));
  assert.equal(request?.pathname, "/_/public/storage/content");
  assert.equal(request?.search, "?deliveryPath=02.+Adhesive+Label%2F002+Logistics+Label%2Fshipping-label-color-2.webp");
  const slashed = storageSiteContentRequest(new URL("http://www.example.com/storage/hello.txt/"));
  assert.equal(slashed?.searchParams.get("deliveryPath"), "hello.txt");
  assert.equal(storageSiteContentRequest(new URL("http://www.example.com/storage")), undefined);
  assert.equal(storageSiteContentRequest(new URL("http://www.example.com/storage/")), undefined);
  assert.equal(storageSiteContentRequest(new URL("http://www.example.com/storage/../secret")), undefined);
  assert.equal(storageSiteContentRequest(new URL("http://www.example.com/notes.txt")), undefined);
});

test("R2 uploads require complete S3 signing credentials", () => {
  assert.equal(readR2Upload({}), undefined);
  assert.throws(() => readR2Upload({ S3_ENDPOINT: "https://account.r2.cloudflarestorage.com" }), /S3_BUCKET/);
});
