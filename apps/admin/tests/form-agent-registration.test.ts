import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { z } from "zod";
import type { FormControlAgentCodec, FormControlRegistration, FormFieldSchema } from "../src/common/form/types";

const root = fileURLToPath(new URL("../src/", import.meta.url));

test("app form registrations publish their stored-value contracts to the draft tools", async () => {
  const server = await createServer({
    root, configFile: false, logLevel: "silent", appType: "custom",
    server: { middlewareMode: true, ws: false },
    resolve: { alias: { "@admin": root } },
    esbuild: { jsx: "automatic" },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("http://localhost:3000") },
  });
  try {
    const { appForm } = await server.ssrLoadModule("/config/form.ts");
    const { formAgent } = await server.ssrLoadModule("/common/form/agent.ts");
    const controls = appForm.controls as Record<string, FormControlRegistration>;
    for (const [name, control] of Object.entries(controls)) {
      assert.ok(typeof control === "object" && (control.agentValue || control.agentCodec || control.agent), name);
    }

    const fields: FormFieldSchema[] = [
      { name: "details", type: "object", props: { fields: [
        { name: "language", type: "autocomplete", options: [{ value: "ts", label: "TypeScript", description: "Typed JavaScript" }] },
        { name: "period", type: "date-range-picker" },
        { name: "sample", type: "code", props: { structured: true, languages: ["typescript"] } },
        { name: "rows", type: "cms-table", props: { columns: ["A", "B"] } },
        { name: "sizes", type: "custom", agentInput: z.array(z.object({ id: z.string(), label: z.string() })) },
        { name: "dynamicRows", type: "cms-table", props: { columnForm: "sizes.label" } },
        { name: "asset", type: "cms-asset" },
      ] } },
      { name: "link", type: "cms-link" },
      { name: "enabled", type: "select", props: { valueType: "boolean" } },
      { name: "storedTime", type: "time-picker", props: { clearable: false } },
      { name: "storedDateTime", type: "datetime-picker" },
      { name: "preciseDateTime", type: "datetime-picker", props: { useSeconds: true } },
      { name: "dateTimeRange", type: "datetime-range-picker" },
      { name: "timeRange", type: "time-range-picker" },
      { name: "region", type: "cascader", options: [
        { label: "Asia", value: "asia", children: [
          { label: "Japan", value: "jp" }, { label: "China", value: "cn", disabled: true },
        ] },
        { label: "Europe", value: "europe", disabled: true, children: [{ label: "France", value: "fr" }] },
      ] },
      { name: "password", type: "password" },
    ];
    const sizes = [{ id: "s", label: "Small" }, { id: "m", label: "Medium" }];
    let values: Record<string, unknown> = {
      details: { language: { value: "ts", label: "Old name" }, sizes, dynamicRows: [["old", "row"]], asset: { id: "asset-1", reference: "asset.image" } },
      link: " /about ",
      storedTime: "09:30:42",
      storedDateTime: "2026-09-01T09:30:42Z",
      password: "hidden",
    };
    let revision = 0;
    const form = formAgent({
      fields, dirty: false, disabled: false, submitting: false,
      compositeControls: new Map([["details", { open: () => true }]]),
      draft: {
        label: "Agent registration", revision: () => String(revision), readAll: () => values,
        read: (name: string) => values[name],
        patch: (entries: [string, unknown][]) => {
          values = { ...values, ...Object.fromEntries(entries) };
          revision++;
        },
      },
      readControlAgentValue: (type: string, props: FormFieldSchema["props"], field: FormFieldSchema) =>
        controls[type]?.agentValue?.(props, field),
      readControlPicker: (type: string) => controls[type]?.agent,
      readControlAgentCodec: (type: string, props: FormFieldSchema["props"], field: FormFieldSchema): FormControlAgentCodec | undefined => {
        const codec = controls[type]?.agentCodec;
        return typeof codec === "function" ? codec(props, field) : codec;
      },
    });
    const run = (name: string, args: Record<string, unknown> = {}) =>
      form.actions[name].execute({ draftRevision: String(revision), ...args }, new AbortController().signal);
    const path = (name: string) => ["details", name];
    const inspected = await run("readNestedValues");
    const listed = inspected.output.fields;
    assert.equal(listed.find((item: { path: string[] }) => item.path[1] === "language").value, "ts");
    const dynamic = listed.find((item: { path: string[] }) => item.path[1] === "dynamicRows");
    assert.equal(dynamic.controlValue.writable, true);
    assert.match(dynamic.controlValue.description, /"Small","Medium"/);
    assert.ok(!listed.some((item: { path: string[] }) => item.path[0] === "password"));
    const asset = listed.find((item: { path: string[] }) => item.path[1] === "asset");
    assert.equal(asset.controlValue.writable, false);
    assert.equal(asset.resourcePicker.kind, "asset");
    assert.equal(asset.resourcePicker.fieldTool, "resourceField");
    for (const [type, kind] of [["cms-asset", "asset"], ["cms-module", "moduleEntry"], ["cms-link", "link"], ["cms-survey", "survey"]]) {
      assert.equal(controls[type]?.agent?.kind, kind);
      assert.ok(controls[type]?.agent?.description);
    }
    assert.deepEqual(JSON.parse((await run("readControlValue", { path: path("asset") })).output.value),
      { id: "asset-1", reference: "asset.image" });
    assert.equal((await run("readFieldValue", { field: "link" })).output.reason, "use_readControlValue");
    assert.equal(JSON.parse((await run("readControlValue", { path: ["link"] })).output.value), "/about");

    const input = { language: "typescript", content: "export {};" };
    const changes = [
      { path: path("language"), value: "ts" },
      { path: path("period"), value: ["2026-01-01", "2026-02-01"] },
      { path: path("sample"), format: "json", value: JSON.stringify(input) },
      { path: path("rows"), format: "json", value: '[["a","b"]]' },
      { path: path("dynamicRows"), format: "json", value: '[["small","medium"]]' },
      { path: path("asset"), value: null },
    ];
    assert.equal((await run("setNestedValues", { changes: [...changes.slice(0, -2), {
      path: path("dynamicRows"), format: "json", value: '[["too narrow"]]',
    }] })).status, "unavailable");
    const changeColumns = { path: path("sizes"), value: [...sizes].reverse() };
    const changeRows = { path: path("dynamicRows"), format: "json", value: '[["a","b"]]' };
    for (const dependentChanges of [[changeColumns, changeRows], [changeRows, changeColumns]]) {
      assert.equal((await run("setNestedValues", { changes: dependentChanges })).output.reason, "change_controlling_fields_separately");
    }
    assert.equal(revision, 0);
    assert.equal((await run("setNestedValues", { changes })).outcome, "applied_to_draft");
    assert.deepEqual(values.details, {
      language: { value: "ts", label: "TypeScript", description: "Typed JavaScript" },
      period: ["2026-01-01", "2026-02-01"], sample: input, rows: [["a", "b"]], sizes, dynamicRows: [["small", "medium"]], asset: null,
    });
    assert.equal((await run("readControlValue", { path: path("sample") })).output.value, JSON.stringify(input));
    assert.equal((await run("setNestedValues", { changes: [
      { path: path("period"), value: ["2026-02-30", "2026-03-01"] },
    ] })).status, "unavailable");
    assert.equal(revision, 1);

    const pending = run("setNestedValues", { changes: [{
      path: path("sample"), format: "json", value: JSON.stringify({ ...input, content: "stale" }),
    }] });
    revision++;
    const rejected = await pending;
    assert.equal(rejected.output.reason, "draft_changed");
    assert.equal(revision, 2);
    assert.equal((await run("readControlValue", { path: path("sample") })).output.value, JSON.stringify(input));
    const codePrefix = JSON.stringify({ ...input, content: "" }).split('""')[0];
    const longSource = JSON.stringify({ ...input, content: "a".repeat(2047 - codePrefix.length - 1) + "🚀" + "b".repeat(10_000) });
    assert.equal(longSource.indexOf("🚀"), 2047);
    assert.equal((await run("setControlValue", { path: path("sample"), value: longSource })).outcome, "applied_to_draft");
    let readBack = "";
    let offset: number | null = 0;
    while (offset !== null) {
      const chunk = await run("readControlValue", { path: path("sample"), offset });
      assert.equal(chunk.status, "ok");
      assert.ok(chunk.output.nextOffset === null || chunk.output.nextOffset > offset);
      assert.doesNotMatch(chunk.output.value, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
      readBack += chunk.output.value;
      offset = chunk.output.nextOffset;
    }
    assert.equal(readBack, longSource);
    assert.equal((await run("setControlValue", { path: path("dynamicRows"), value: '[["too narrow"]]' })).status, "unavailable");
    assert.equal((await run("setControlValue", { path: path("dynamicRows"), value: '[["new small","new medium"]]' })).outcome, "applied_to_draft");

    const { singleSelectOptions } = await server.ssrLoadModule("/common/form/select/option-value.ts");
    const { selectableCascaderPaths } = await server.ssrLoadModule("/common/form/cascader/options.ts");
    const bool = await run("readOptions", { field: "enabled" });
    assert.deepEqual(bool.output.options, singleSelectOptions(undefined, "boolean").map(({ label, value }: { label: string; value: string }) =>
      ({ label, value: value === "true" })));
    const regions = fields.find((field) => "name" in field && field.name === "region");
    const paths = selectableCascaderPaths(regions?.options);
    assert.deepEqual(paths.map((items: Array<{ value: string }>) => items.map(({ value }) => value)), [["asia", "jp"]]);
    assert.deepEqual((await run("readOptions", { field: "region" })).output.options, [{ label: "Japan", value: "jp" }]);
    for (const unavailable of ["cn", "fr", "asia"]) {
      assert.equal((await run("setValues", { values: { region: unavailable } })).status, "unavailable");
    }
    assert.equal((await run("setValues", { values: { enabled: true, region: "jp" } })).outcome, "applied_to_draft");
    assert.equal(values.enabled, true);
    assert.equal(values.region, "jp");
    for (const value of ["2026-02-30T09:30:42Z", "2026-09-01T25:30:42Z"]) {
      assert.equal((await run("setValues", { values: { storedDateTime: value } })).status, "unavailable");
    }
    assert.equal((await run("setValues", { values: { storedTime: "" } })).status, "unavailable");
    assert.equal((await run("setValues", { values: {
      storedTime: values.storedTime, storedDateTime: values.storedDateTime, preciseDateTime: "2026-09-02 08:20",
    } })).outcome, "applied_to_draft");
    assert.equal(values.storedTime, "09:30:42");
    assert.equal(values.storedDateTime, "2026-09-01 09:30:42");
    assert.equal(values.preciseDateTime, "2026-09-02 08:20:00");
    assert.equal((await run("setValues", { values: {
      dateTimeRange: ["2026-03-08T02:30:42Z", "2026-03-08 18:30"],
      timeRange: ["09:30:42", "17:00"],
    } })).outcome, "applied_to_draft");
    assert.deepEqual(values.dateTimeRange, ["2026-03-08 02:30:42", "2026-03-08 18:30"]);
    assert.deepEqual(values.timeRange, ["09:30:42", "17:00"]);
  } finally {
    await server.close();
  }
});
