import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { before, after, test } from "node:test";
import { createServer, type ViteDevServer } from "vite";
import { planAssetResolveRequests } from "@admin/features/cms/assets/lib/resolve-plan.ts";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
let server: ViteDevServer;
let collect: (values: readonly unknown[]) => { assetIds: string[]; modules: { reference: string; id: string }[] };
let labelSources: (type: string | undefined, value: unknown) => readonly unknown[];
let cardImage: (type: "object" | "array" | "tree", value: unknown, fields: readonly { id: string; type: string; label: string; default: unknown }[]) => readonly { reference: string; id: string }[];
before(async () => {
  server = await createServer({ root: adminRoot, configFile: false, logLevel: "silent", appType: "custom", server: { middlewareMode: true }, resolve: { alias: { "@admin": adminRoot } } });
  const labels = await server.ssrLoadModule("/features/cms/form/column-labels.ts");
  collect = labels.collectCmsColumnReferences;
  labelSources = labels.columnLabelSources;
  cardImage = labels.columnCardImageValue;
});
after(async () => { await server?.close(); });
const id = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

test("50 product rows retain all nested image references and resolve in bounded requests", () => {
  const rows = Array.from({ length: 50 }, (_, row) => ({
    images: Array.from({ length: 5 }, (_, column) => ({ reference: "asset.image", id: id(row * 5 + column + 1) })),
  }));
  const collected = collect([...rows, rows[0], { reference: "asset.image", id: "invalid" }]);
  assert.equal(collected.assetIds.length, 250);
  assert.ok(collected.assetIds.includes(id(250)));
  const storageIds = [id(251)];
  const requests = planAssetResolveRequests({ cmsAssetIds: collected.assetIds, storageIds });
  assert.deepEqual(requests.map((request) => request.cmsAssetIds?.length), [100, 100, 50]);
  assert.deepEqual(requests.flatMap((request) => request.cmsAssetIds ?? []), collected.assetIds);
  assert.deepEqual(requests.map((request) => request.storageIds), [storageIds, undefined, undefined]);
  assert.deepEqual(planAssetResolveRequests({}), []);
});

test("entry columns ask only for the reference the cell draws", () => {
  const banners = Array.from({ length: 5 }, (_, index) => ({ image: { reference: "asset.image", id: id(index + 1) } }));
  assert.deepEqual(collect(labelSources("array", banners)).assetIds, []);
  const cardFields = [{ id: "image", type: "image", label: "Image", default: null }];
  assert.deepEqual(collect(cardImage("array", banners, cardFields)).assetIds, [id(1)]);
  const files = Array.from({ length: 4 }, (_, index) => ({ reference: "asset.file", id: id(index + 1) }));
  assert.deepEqual(collect(labelSources("files", files)).assetIds, [id(1)]);
  const products = Array.from({ length: 3 }, (_, index) => ({ reference: "module.product", id: id(index + 20) }));
  assert.deepEqual(collect(labelSources("modules", products)).modules.map((item) => item.id), [id(20)]);
  assert.deepEqual(collect(labelSources("image", { reference: "asset.image", id: id(9) })).assetIds, [id(9)]);
});

test("other column references are collected completely for their batching resolvers", () => {
  const rows = Array.from({ length: 201 }, (_, index) => ({ entry: { reference: "module.product", id: id(index + 1) } }));
  const collected = collect(rows);
  assert.equal(collected.modules.length, 201);
});
