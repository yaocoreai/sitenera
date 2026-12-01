import assert from "node:assert/strict";
import type { SettingConditionOperator } from "../../../packages/service/features/cms/contract/setting-condition.ts";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { after, before, describe, it } from "node:test";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

type SettingField = {
  type: string;
  id: string;
  label: string;
  default: unknown;
  content?: string;
  options?: Array<{ label: string; value: string | number }>;
  fields?: SettingField[];
  items?: { type: "object"; fields: SettingField[] };
  itemValue?: SettingField;
  columns?: string[];
  columnForm?: string;
  visibleWhen?: { all?: Array<{ field: string; operator: SettingConditionOperator; value?: unknown }> };
};

type SummaryDetail =
  | { kind: "text"; text: string }
  | { kind: "link" | "module" | "survey" };

type SummaryMatch = {
  title?: string;
  imageId?: string;
  moreFields: number;
  details: SummaryDetail[];
};

const setting = (field: Pick<SettingField, "type" | "id"> & Partial<SettingField>): SettingField => ({
  label: field.id,
  default: null,
  ...field,
});

function summaryNodeText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  const props = node.props as { text?: unknown; children?: unknown } | null;
  if (!props) return "";
  const own = typeof props.text === "string" ? props.text : "";
  const children = Array.isArray(props.children) ? props.children : props.children == null ? [] : [props.children];
  return `${own}${children.map((child) => summaryNodeText(child)).join("")}`;
}

const asset = (id: string) => ({ reference: "asset.image" as const, id });

describe("CMS setting summary", () => {
  let server: ViteDevServer;
  let matchCmsSettingSummary: (fields: readonly SettingField[], value: Record<string, unknown>) => SummaryMatch;
  let summaryModuleImageRefs: (fields: readonly SettingField[], value: Record<string, unknown>) => Array<{ reference: string; id: string }>;

  before(async () => {
    server = await createServer({
      root: adminRoot,
      configFile: false,
      logLevel: "silent",
      appType: "custom",
      server: { middlewareMode: true },
      resolve: { alias: { "@admin": adminRoot } },
    });
    const loaded = await server.ssrLoadModule("/features/cms/form/setting-summary-match.ts") as {
      matchCmsSettingSummary: typeof matchCmsSettingSummary;
      summaryModuleImageRefs: typeof summaryModuleImageRefs;
    };
    matchCmsSettingSummary = loaded.matchCmsSettingSummary;
    summaryModuleImageRefs = loaded.summaryModuleImageRefs;
  });

  after(async () => {
    await server?.close();
  });

  it("reads the stored content instead of a source selector", () => {
    const sourced = matchCmsSettingSummary([
      setting({ type: "text", id: "re", label: "Source" }),
      setting({ type: "textarea", id: "custom", label: "Custom" }),
    ], { re: "custom", custom: "Premium Sample Widget" });
    assert.equal(sourced.title, "Premium Sample Widget");
    const source = sourced.details.find((detail) => detail.kind === "text");
    assert.equal(source?.kind === "text" ? source.text : "", "custom");

    const labeled = matchCmsSettingSummary([
      setting({ type: "text", id: "label", label: "Label" }),
      setting({ type: "text", id: "re", label: "Re" }),
      setting({ type: "text", id: "custom", label: "Custom" }),
    ], { label: "Adhesive Type", re: "custom", custom: "Rubber" });
    assert.equal(labeled.title, "Adhesive Type");

    const titled = matchCmsSettingSummary([
      setting({ type: "text", id: "titleRe", label: "Title Re" }),
      setting({ type: "textarea", id: "title", label: "Title" }),
    ], { titleRe: "custom", title: "Name of Product" });
    assert.equal(titled.title, "Name of Product");

    const numbered = matchCmsSettingSummary([
      setting({ type: "text", id: "imageRe", label: "Image Re" }),
      setting({ type: "text", id: "detailRe1", label: "Detail Re1" }),
      setting({ type: "textarea", id: "custom", label: "Custom" }),
    ], { imageRe: "image", detailRe1: "custom", custom: "Point detail" });
    assert.equal(numbered.title, "Point detail");
  });

  it("uses textarea, html, and rich text as the card title", () => {
    assert.equal(matchCmsSettingSummary([setting({ type: "textarea", id: "text", label: "Text" })], { text: "  A paragraph  " }).title, "A paragraph");
    assert.equal(matchCmsSettingSummary([setting({ type: "html", id: "body", label: "Body" })], { body: { content: "<p>Html title</p>", references: [] } }).title, "Html title");
    assert.equal(matchCmsSettingSummary([setting({ type: "rich", id: "body", label: "Body" })], { body: { content: [{ text: "Rich title" }], references: [] } }).title, "Rich title");
    const paired = matchCmsSettingSummary([
      setting({ type: "text", id: "title", label: "Title" }),
      setting({ type: "textarea", id: "kicker", label: "Kicker" }),
    ], { title: "Lead", kicker: "Secondary" });
    assert.equal(paired.title, "Lead");
    assert.equal(paired.details.find((detail) => detail.kind === "text")?.text, "Secondary");
  });

  it("skips a text id field and prefers title, name, and label", () => {
    const fields = [
      setting({ type: "text", id: "id", label: "ID" }),
      setting({ type: "text", id: "kicker", label: "Kicker" }),
      setting({ type: "textarea", id: "title", label: "Title" }),
    ];
    const match = matchCmsSettingSummary(fields, { id: "uuid", kicker: "News", title: "Headline" });
    assert.equal(match.title, "Headline");
    assert.equal(match.moreFields, 0);
    assert.deepEqual(match.details.map((detail) => detail.kind === "text" ? detail.text : ""), ["News"]);
  });

  it("reads the first image from a list and a file whose id is not a preferred image name", () => {
    const images = matchCmsSettingSummary(
      [setting({ type: "images", id: "gallery", label: "Gallery" })],
      { gallery: [asset("first"), asset("second")] },
    );
    assert.equal(images.imageId, "first");

    const avatar = matchCmsSettingSummary(
      [
        setting({ type: "file", id: "attachment", label: "Attachment" }),
        setting({ type: "file", id: "avatar", label: "Avatar" }),
      ],
      { attachment: asset("pdf"), avatar: asset("face") },
    );
    assert.equal(avatar.imageId, "face");
    assert.equal(avatar.moreFields, 1);
  });

  it("keeps an image ahead of a file, and shows references plus nested content", () => {
    const fields = [
      setting({ type: "text", id: "kicker", label: "Kicker" }),
      setting({ type: "image", id: "background", label: "Background" }),
      setting({ type: "file", id: "avatar", label: "Avatar" }),
      setting({ type: "module", id: "entry", label: "Entry" }),
      setting({
        type: "array",
        id: "blocks",
        label: "Blocks",
        items: {
          type: "object",
          fields: [setting({ type: "text", id: "label", label: "Label" })],
        },
      }),
      setting({ type: "select", id: "status", label: "Status", options: [{ label: "Published", value: 1 }] }),
    ];
    const match = matchCmsSettingSummary(fields, {
      kicker: "News",
      background: asset("bg"),
      avatar: asset("face"),
      entry: { reference: "module.article", id: "entry-1" },
      blocks: [{ label: "Intro" }, { label: "Next" }],
      status: 1,
    });
    assert.equal(match.title, "News");
    assert.equal(match.imageId, "bg");
    assert.equal(match.moreFields, 1);
    assert.deepEqual(match.details.map((detail) => detail.kind), ["module", "text", "text"]);
    assert.equal(match.details[1]?.kind === "text" ? match.details[1].text : "", "Intro (+1)");
    assert.equal(match.details[2]?.kind === "text" ? match.details[2].text : "", "Published");
  });

  it("lifts a nested object's title and image onto the parent card", () => {
    const match = matchCmsSettingSummary(
      [setting({
        type: "object",
        id: "media",
        label: "Media",
        fields: [
          setting({ type: "text", id: "label", label: "Label" }),
          setting({ type: "image", id: "file", label: "File" }),
        ],
      })],
      { media: { label: "Studio", file: asset("img-1") } },
    );
    assert.equal(match.title, "Studio");
    assert.equal(match.imageId, "img-1");
    assert.equal(match.moreFields, 0);
    assert.deepEqual(match.details, []);
  });

  it("keeps a nested object's remaining fields on the parent card", () => {
    const media = setting({
      type: "object",
      id: "media",
      label: "Media",
      fields: [
        setting({ type: "text", id: "label", label: "Label" }),
        setting({ type: "image", id: "file", label: "File" }),
        setting({ type: "text", id: "caption", label: "Caption" }),
        setting({ type: "number", id: "width", label: "Width" }),
        setting({ type: "number", id: "height", label: "Height" }),
        setting({ type: "number", id: "weight", label: "Weight" }),
      ],
    });
    const lifted = matchCmsSettingSummary([media], {
      media: { label: "Studio", file: asset("img-1"), caption: "Desk", width: 10, height: 20, weight: 3 },
    });
    assert.equal(lifted.title, "Studio");
    assert.equal(lifted.imageId, "img-1");
    assert.deepEqual(
      lifted.details.flatMap((detail) => detail.kind === "text" ? [detail.text] : []),
      ["Desk", "10", "20"],
    );
    assert.equal(lifted.moreFields, 1);

    const besideTitle = matchCmsSettingSummary(
      [
        setting({ type: "text", id: "title", label: "Title" }),
        setting({ type: "image", id: "image", label: "Image" }),
        media,
      ],
      {
        title: "Page",
        image: asset("cover"),
        media: { label: "Studio", file: asset("img-1"), caption: "Desk", width: 10, height: 20, weight: 3 },
      },
    );
    assert.equal(besideTitle.title, "Page");
    assert.equal(besideTitle.imageId, "cover");
    assert.deepEqual(
      besideTitle.details.flatMap((detail) => detail.kind === "text" ? [detail.text] : []),
      ["Studio", "Desk", "10"],
    );
    assert.equal(besideTitle.moreFields, 3);
  });

  it("keeps a nested module reference on the parent description", () => {
    const match = matchCmsSettingSummary(
      [
        setting({ type: "text", id: "title", label: "Title" }),
        setting({ type: "image", id: "image", label: "Image" }),
        setting({
          type: "object",
          id: "meta",
          label: "Meta",
          fields: [
            setting({ type: "text", id: "label", label: "Label" }),
            setting({ type: "module", id: "entry", label: "Entry" }),
          ],
        }),
      ],
      {
        title: "Page",
        image: asset("cover"),
        meta: { label: "Studio", entry: { reference: "module.article", id: "entry-1" } },
      },
    );
    assert.equal(match.title, "Page");
    assert.deepEqual(match.details.map((detail) => detail.kind), ["text", "module"]);
    assert.equal(match.details[0]?.kind === "text" ? match.details[0].text : "", "Studio");
    assert.equal(match.moreFields, 0);
  });

  it("keeps a collection item's module on the parent description", () => {
    const blocks = setting({
      type: "array",
      id: "blocks",
      label: "Blocks",
      items: {
        type: "object",
        fields: [
          setting({ type: "text", id: "title", label: "Title" }),
          setting({ type: "module", id: "entry", label: "Entry" }),
        ],
      },
    });
    const lifted = matchCmsSettingSummary([blocks], {
      blocks: [
        { title: "Intro", entry: { reference: "module.article", id: "entry-1" } },
        { title: "Next", entry: { reference: "module.article", id: "entry-2" } },
      ],
    });
    assert.equal(lifted.title, "Intro (+1)");
    assert.deepEqual(lifted.details.map((detail) => detail.kind), ["module"]);
    assert.equal(lifted.moreFields, 0);

    const beside = matchCmsSettingSummary(
      [
        setting({ type: "text", id: "title", label: "Title" }),
        setting({ type: "image", id: "image", label: "Image" }),
        blocks,
      ],
      {
        title: "Page",
        image: asset("cover"),
        blocks: [
          { title: "Intro", entry: { reference: "module.article", id: "entry-1" } },
          { title: "Next", entry: { reference: "module.article", id: "entry-2" } },
        ],
      },
    );
    assert.equal(beside.title, "Page");
    assert.deepEqual(beside.details.map((detail) => detail.kind), ["text", "module"]);
    assert.equal(beside.details[0]?.kind === "text" ? beside.details[0].text : "", "Intro (+1)");
    assert.equal(beside.moreFields, 0);
  });

  it("keeps the collection count when that collection supplies the card image", () => {
    const match = matchCmsSettingSummary(
      [
        setting({ type: "text", id: "title", label: "Title" }),
        setting({
          type: "array",
          id: "blocks",
          label: "Blocks",
          items: {
            type: "object",
            fields: [
              setting({ type: "text", id: "title", label: "Title" }),
              setting({ type: "image", id: "image", label: "Image" }),
            ],
          },
        }),
      ],
      {
        title: "Page",
        blocks: [
          { title: "Intro", image: asset("img") },
          { title: "Next" },
          { title: "Last" },
        ],
      },
    );
    assert.equal(match.title, "Page");
    assert.equal(match.imageId, "img");
    assert.equal(match.details[0]?.kind === "text" ? match.details[0].text : "", "Intro (+2)");
    assert.equal(match.moreFields, 0);
  });

  it("counts nested fields when the description slots are already full", () => {
    const match = matchCmsSettingSummary(
      [
        setting({ type: "text", id: "title", label: "Title" }),
        setting({ type: "number", id: "a", label: "A" }),
        setting({ type: "number", id: "b", label: "B" }),
        setting({ type: "number", id: "c", label: "C" }),
        setting({
          type: "object",
          id: "meta",
          label: "Meta",
          fields: [
            setting({ type: "number", id: "w", label: "W" }),
            setting({ type: "number", id: "x", label: "X" }),
            setting({ type: "number", id: "y", label: "Y" }),
            setting({ type: "number", id: "z", label: "Z" }),
          ],
        }),
      ],
      { title: "Page", a: 1, b: 2, c: 3, meta: { w: 1, x: 2, y: 3, z: 4 } },
    );
    assert.equal(match.details.length, 3);
    assert.equal(match.moreFields, 4);
  });

  it("counts schema fields that are not already shown on the card", () => {
    const fields = [
      setting({ type: "text", id: "title", label: "Title" }),
      setting({ type: "image", id: "image", label: "Image" }),
      setting({ type: "text", id: "id", label: "ID" }),
      ...Array.from({ length: 12 }, (_, index) => setting({ type: "number", id: `metric${index}`, label: `Metric ${index}` })),
    ];
    const match = matchCmsSettingSummary(fields, {
      title: "Hero",
      image: asset("cover"),
      id: "stable",
      metric0: 1,
      metric1: 2,
      metric2: 3,
    });
    assert.equal(match.title, "Hero");
    assert.equal(match.imageId, "cover");
    assert.equal(match.details.length, 3);
    assert.equal(match.moreFields, 9);
  });

  it("gives handwritten trees and scalar arrays a summary card", async () => {
    const loaded = await server.ssrLoadModule("/features/cms/form/setting-fields.ts") as {
      builtinCmsFormTypes: { mappers: Readonly<Record<string, unknown>> };
      toCmsFormFields: (fields: readonly Record<string, unknown>[], registry: { mappers: Readonly<Record<string, unknown>> }) => Array<{ type?: string; props?: { summary?: (value: Record<string, unknown>, values?: Record<string, unknown>, index?: number) => { title?: string; description?: unknown }; readItem?: (stored: unknown) => { value: unknown }; writeItem?: (item: { value: unknown }) => unknown } }>;
      valueTypeNodeToSettingField: (field: Record<string, unknown>) => Record<string, unknown>;
    };
    const remarkField = {
      type: "text",
      id: "remark",
      label: "Remark",
      default: "",
    };
    const pending = loaded.toCmsFormFields([remarkField], { mappers: {} });
    assert.deepEqual(pending, []);
    assert.throws(
      () => loaded.toCmsFormFields([remarkField], { mappers: { link: () => ({ type: "link" }) } }),
      /Unsupported CMS Setting type: text/,
    );
    const remark = loaded.toCmsFormFields([remarkField], loaded.builtinCmsFormTypes)[0];
    assert.equal(remark?.type, "input");

    const tree = loaded.toCmsFormFields([{
      type: "tree",
      id: "items",
      label: "Items",
      default: [],
      nodes: [{ type: "textarea", id: "text", label: "Text", default: "" }],
    }], loaded.builtinCmsFormTypes)[0];
    assert.equal(tree?.props?.summary?.({ text: "Root" })?.title, "Root");

    const notes = loaded.valueTypeNodeToSettingField({
      type: "array",
      key: "notes",
      label: "Notes",
      items: { type: "text" },
    });
    const array = loaded.toCmsFormFields([notes], loaded.builtinCmsFormTypes)[0];
    assert.equal(array?.type, "array");
    assert.deepEqual(array?.props?.readItem?.("Alpha"), { value: "Alpha" });
    assert.equal(array?.props?.writeItem?.({ value: "Alpha" }), "Alpha");
    assert.equal(array?.props?.summary?.({ value: "Alpha" }, {}, 0)?.title, "Alpha");

    const team = loaded.toCmsFormFields([{
      type: "object",
      id: "team",
      label: "Team",
      default: {},
      fields: [
        { type: "text", id: "text", label: "Text", default: "" },
        { type: "text", id: "href", label: "Href", default: "" },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    assert.equal(team?.props?.summary?.({ text: "Default Group", href: "/team" })?.title, "Default Group");

    const gradient = loaded.toCmsFormFields([{
      type: "object",
      id: "gradient",
      label: "Gradient",
      default: {},
      fields: [
        { type: "number", id: "angle", label: "Angle", default: 90 },
        { type: "color", id: "colorStart", label: "Start", default: "#2458B4" },
        { type: "color", id: "colorEnd", label: "End", default: "#153270" },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    const gradientSummary = gradient?.props?.summary?.({ angle: 90, colorStart: "#2458B4", colorEnd: "#153270" });
    assert.equal(gradientSummary?.title, "#2458B4");
    assert.equal(typeof gradientSummary?.description, "object");

    const sourced = loaded.toCmsFormFields([{
      type: "object",
      id: "title",
      label: "Title",
      default: {},
      fields: [
        { type: "text", id: "re", label: "Source", default: "custom" },
        { type: "textarea", id: "custom", label: "Custom", default: "" },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    assert.equal(sourced?.props?.summary?.({ re: "custom", custom: "Premium Sample Widget" })?.title, "Premium Sample Widget");

    const counted = loaded.toCmsFormFields([{
      type: "object",
      id: "count",
      label: "Count",
      default: {},
      fields: [{ type: "number", id: "total", label: "Total", default: 0 }],
    }], loaded.builtinCmsFormTypes)[0];
    assert.equal(counted?.props?.summary?.({ total: 3 })?.title, "3");

    const gallery = loaded.toCmsFormFields([{
      type: "object",
      id: "images",
      label: "Images",
      default: {},
      fields: [
        { type: "number", id: "interval", label: "Interval", default: 0 },
        { type: "text", id: "re", label: "Source", default: "custom" },
        { type: "image", id: "image", label: "Image", default: null },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    const gallerySummary = gallery?.props?.summary?.({
      interval: 0,
      re: "custom",
      image: { reference: "asset.image", id: "slide-1" },
    });
    assert.equal(gallerySummary?.title?.props?.id, "slide-1");
    assert.equal(gallerySummary?.title?.props?.fallback, "Images");
    assert.equal(summaryNodeText(gallerySummary?.description).includes("0"), true);
    assert.equal(summaryNodeText(gallerySummary?.title).includes("0"), false);
    const emptyGallery = gallery?.props?.summary?.({ interval: 0, re: "custom", image: null });
    assert.equal(emptyGallery?.title?.props?.text, "Images");
    assert.equal(summaryNodeText(emptyGallery?.description).includes("0"), true);
    assert.equal(summaryNodeText(emptyGallery?.description).includes("custom"), true);

    const slides = loaded.toCmsFormFields([{
      type: "object",
      id: "images",
      label: "Images",
      default: {},
      fields: [
        { type: "number", id: "interval", label: "Interval", default: 0 },
        { type: "text", id: "re", label: "Source", default: "custom" },
        { type: "array", id: "custom", label: "Custom", default: null, items: { type: "object", fields: [
          { type: "select", id: "kind", label: "Kind", default: "image", options: [{ label: "Image", value: "image" }, { label: "Video", value: "video" }] },
          { type: "image", id: "image", label: "Image", default: null },
          { type: "text", id: "alt", label: "Alt", default: "" },
        ] } },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    const untitledSlide = slides?.props?.summary?.({
      interval: 0,
      re: "custom",
      custom: [{ kind: "image", image: { reference: "asset.image", id: "slide-1" }, alt: "" }],
    });
    assert.equal(untitledSlide?.title?.props?.id, "slide-1");
    assert.equal(untitledSlide?.title?.props?.fallback, "Images");
    assert.equal(untitledSlide?.title?.props?.extra, 0);
    assert.equal(summaryNodeText(untitledSlide?.description).includes("Image"), true);
    const manySlides = slides?.props?.summary?.({
      interval: 0,
      re: "custom",
      custom: [
        { kind: "image", image: { reference: "asset.image", id: "slide-1" }, alt: "" },
        { kind: "image", image: { reference: "asset.image", id: "slide-2" }, alt: "" },
        { kind: "image", image: { reference: "asset.image", id: "slide-3" }, alt: "" },
      ],
    });
    assert.equal(manySlides?.title?.props?.id, "slide-1");
    assert.equal(manySlides?.title?.props?.extra, 2);
    assert.equal(summaryNodeText(manySlides?.description).includes("3"), false);
    const captionedSlide = slides?.props?.summary?.({
      interval: 0,
      re: "custom",
      custom: [{ kind: "image", image: { reference: "asset.image", id: "slide-1" }, alt: "Factory" }],
    });
    assert.equal(captionedSlide?.title, "Factory");
    const captionedSlides = slides?.props?.summary?.({
      interval: 0,
      re: "custom",
      custom: [
        { kind: "image", image: { reference: "asset.image", id: "slide-1" }, alt: "Factory" },
        { kind: "image", image: { reference: "asset.image", id: "slide-2" }, alt: "" },
        { kind: "image", image: { reference: "asset.image", id: "slide-3" }, alt: "" },
      ],
    });
    assert.equal(captionedSlides?.title, "Factory (+2)");

    const themeOnly = loaded.toCmsFormFields([{
      type: "object",
      id: "pagination",
      label: "Pagination",
      default: {},
      fields: [{ type: "select", id: "theme", label: "Theme", default: "", options: [{ label: "Theme2", value: "Theme2" }] }],
    }], loaded.builtinCmsFormTypes)[0];
    assert.equal(themeOnly?.props?.summary?.({ theme: "Theme2" })?.title?.props?.text, "Theme2");
    assert.equal(themeOnly?.props?.summary?.({ theme: "" })?.title?.props?.text, "Pagination");
    const numbered = loaded.toCmsFormFields([{
      type: "object",
      id: "pagination",
      label: "Pagination",
      default: {},
      fields: [
        { type: "select", id: "theme", label: "Theme", default: "", options: [
          { label: "Number", value: "" },
          { label: "Theme2", value: "Theme2" },
          { label: "Theme3", value: "Theme3" },
        ] },
        { type: "text", id: "textMore", label: "Text More", default: "Load More", visibleWhen: { all: [{ field: "theme", operator: "eq", value: "Theme2" }] } },
        { type: "text", id: "textLoading", label: "Text Loading", default: "Loading More", visibleWhen: { all: [{ field: "theme", operator: "eq", value: "Theme3" }] } },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    const numberPage = numbered?.props?.summary?.({ theme: "", textMore: "Load More", textLoading: "Loading More" });
    assert.equal(numberPage?.title?.props?.text, "Number");
    const themedPage = numbered?.props?.summary?.({ theme: "Theme2", textMore: "Load More", textLoading: "Loading More" });
    assert.equal(themedPage?.title, "Load More");
    const flagged = loaded.toCmsFormFields([{
      type: "object",
      id: "flag",
      label: "Flag",
      default: {},
      fields: [{ type: "switch", id: "enabled", label: "Enabled", default: false }],
    }], loaded.builtinCmsFormTypes)[0];
    assert.equal(flagged?.props?.summary?.({ enabled: true })?.title?.props?.text, "Yes");

    const countedEntry = loaded.toCmsFormFields([{
      type: "object",
      id: "slide",
      label: "Slide",
      default: {},
      fields: [
        { type: "number", id: "interval", label: "Interval", default: 0 },
        { type: "module", id: "product", label: "Product", reference: "product", default: null },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    const slideSummary = countedEntry?.props?.summary?.({
      interval: 0,
      product: { reference: "module.product", id: "widget-1" },
    });
    assert.notEqual(slideSummary?.title, "0");
    assert.equal(typeof slideSummary?.title, "object");
    assert.equal(summaryNodeText(slideSummary?.description).includes("0"), true);
    assert.equal(summaryNodeText(slideSummary?.title).includes("0"), false);

    const markers = loaded.toCmsFormFields([{
      type: "object",
      id: "articleRe",
      label: "Article Re",
      default: {},
      fields: [
        { type: "text", id: "imageRe", label: "Image Re", default: "custom" },
        { type: "text", id: "titleRe", label: "Title Re", default: "custom" },
        { type: "text", id: "descRe", label: "Desc Re", default: "custom" },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    const markerSummary = markers?.props?.summary?.({ imageRe: "custom", titleRe: "custom", descRe: "custom" });
    assert.equal(markerSummary?.title?.props?.text, "Article Re");
    assert.equal(typeof markerSummary?.description, "object");

    const linked = loaded.toCmsFormFields([{
      type: "object",
      id: "target",
      label: "Target",
      default: {},
      fields: [{ type: "link", id: "page", label: "Page", default: null }],
    }], loaded.builtinCmsFormTypes)[0];
    const linkSummary = linked?.props?.summary?.({ page: { target: "_self", reference: "module.article", id: "entry-1" } });
    assert.equal(summaryNodeText(linkSummary?.title).includes("Page"), false);
    assert.equal(typeof linkSummary?.title, "object");
    assert.equal(linkSummary?.description, undefined);

    const sourcedProducts = loaded.toCmsFormFields([{
      type: "object",
      id: "products",
      label: "Products",
      default: {},
      fields: [
        { type: "text", id: "re", label: "Re", default: "custom" },
        { type: "modules", id: "custom", label: "Custom", reference: "product", default: [] },
      ],
    }], loaded.builtinCmsFormTypes)[0];
    const productSummary = sourcedProducts?.props?.summary?.({
      re: "custom",
      custom: [{ reference: "module.product", id: "widget-1" }],
    });
    assert.equal(summaryNodeText(productSummary?.title).includes("custom"), false);
    assert.equal(summaryNodeText(productSummary?.title).includes("Custom"), false);
    assert.equal(summaryNodeText(productSummary?.description).includes("custom"), true);
  });

  it("keeps the object editor heading to one line of the card title", async () => {
    const loaded = await server.ssrLoadModule("/common/form/object/object-control-utils.ts") as {
      objectEditorTitle: (title: unknown, label: string) => { text: string; literal: boolean };
    };
    const content = loaded.objectEditorTitle("Search", "Title");
    assert.equal(content.text, "Search");
    assert.equal(content.literal, true);
    const fallback = loaded.objectEditorTitle({ text: "nope" }, "Title");
    assert.equal(fallback.text, "Title");
    assert.equal(fallback.literal, false);
    const long = "Premium Sample Widget. ".repeat(8);
    const heading = loaded.objectEditorTitle(`${long}\nSecond line`, "Title");
    assert.equal(heading.text.endsWith("…"), true);
    assert.equal(heading.text.includes("\n"), false);
    assert.equal(heading.text.length <= 80, true);
    assert.equal(heading.literal, true);
    const frames = await server.ssrLoadModule("/common/form/object/object-control-utils.ts") as {
      objectEditorFrameTitle: (title: unknown, label: string) => { title: unknown; breadcrumbLabel: string; literal: boolean };
    };
    const node = { props: { text: "Page" } };
    const frame = frames.objectEditorFrameTitle(node, "Target");
    assert.equal(frame.title, node);
    assert.equal(frame.breadcrumbLabel, "Target");
    assert.equal(frame.literal, false);
    const stored = frames.objectEditorFrameTitle("Search", "Target");
    assert.equal(stored.title, "Search");
    assert.equal(stored.literal, true);
  });

  it("shows stored object headings as text instead of interface copy", async () => {
    const loaded = await server.ssrLoadModule("/common/form/composite-frame-title.ts") as {
      compositeFrameHeading: (title: string, literal: boolean, nested: boolean, length: number) => { props?: { children?: unknown } } | string;
      compositeFrameCrumb: (index: number, label: string, literal: boolean) => string;
    };
    const hashing = await import("../scripts/i18n/hash.ts");
    const manifest = await server.ssrLoadModule("/common/i18n/manifest.ts") as {
      installManifest: (scenes: Record<string, { context: string; texts: Record<string, string> }>) => void;
    };
    const store = await server.ssrLoadModule("/common/i18n/store.ts") as {
      applyScenes: (locale: "zh", incoming: Record<string, { stamp: string; texts: Record<string, string> }>) => void;
      setActiveLocale: (locale: "zh" | undefined) => void;
    };
    const locale = await server.ssrLoadModule("/common/i18n/locale.ts") as {
      setLocale: (locale: "en" | "zh") => void;
    };
    const texts = ["Search", "Level {length} · {title}"];
    manifest.installManifest({
      "admin-ui.common.form.composite-frame-title": { context: "test", texts: Object.fromEntries(texts.map((text) => [hashing.textHash(text), text])) },
    });
    store.applyScenes("zh", {
      "admin-ui.common.form.composite-frame-title": { stamp: "1", texts: { [hashing.textHash("Search")]: "\u641c\u7d22", [hashing.textHash("Level {length} · {title}")]: "\u7b2c {length} \u7ea7 · {title}" } },
    });
    const previousDocument = globalThis.document;
    globalThis.document = { documentElement: { lang: "en" } } as Document;
    locale.setLocale("zh");
    store.setActiveLocale("zh");
    try {
      const heading = loaded.compositeFrameHeading("Search", true, false, 1);
      assert.equal(typeof heading, "object");
      assert.equal(heading && typeof heading === "object" ? heading.props?.children : "", "Search");
      assert.equal(loaded.compositeFrameHeading("Search", false, false, 1), "\u641c\u7d22");
      const nested = loaded.compositeFrameHeading("Search", true, true, 2);
      assert.equal(typeof nested, "string");
      assert.equal(String(nested).includes("Search"), true);
      assert.equal(String(nested).includes("\u641c\u7d22"), false);
      const translatedNested = String(loaded.compositeFrameHeading("Search", false, true, 2));
      assert.equal(translatedNested.includes("\u641c\u7d22"), true);
      const crumb = loaded.compositeFrameCrumb(0, "Search", true);
      assert.equal(crumb.includes("Search"), true);
      assert.equal(crumb.includes("\u641c\u7d22"), false);
      const labelCrumb = loaded.compositeFrameCrumb(0, "Search", false);
      assert.equal(labelCrumb.includes("\u641c\u7d22"), true);
      const card = { props: { children: "Search" } };
      assert.equal(loaded.compositeFrameHeading(card, false, false, 1), card);
      const nestedCard = loaded.compositeFrameHeading(card, false, true, 2);
      assert.equal(summaryNodeText(nestedCard).includes("Search"), true);
      assert.equal(summaryNodeText(nestedCard).includes("\u641c\u7d22"), false);
      assert.equal(summaryNodeText(nestedCard).includes("\u7b2c 2 \u7ea7"), true);
    } finally {
      store.setActiveLocale(undefined);
      locale.setLocale("en");
      globalThis.document = previousDocument;
    }
  });

  it("keeps a missing custom property type as an error after the form catalog is published", async () => {
    const loaded = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as {
      buildCustomPropertyFields: (
        definitions: readonly { type: string }[],
        moduleKeysById: ReadonlyMap<string, string>,
        registry: { mappers: Readonly<Record<string, unknown>> },
      ) => unknown[];
    };
    const definition = { type: "text" };
    assert.deepEqual(loaded.buildCustomPropertyFields([definition], new Map(), { mappers: {} }), []);
    assert.throws(
      () => loaded.buildCustomPropertyFields([definition], new Map(), { mappers: { link: () => ({ type: "link" }) } }),
      /Unsupported custom property type: text/,
    );
  });

  it("maps fixed field keys to form definitions and saves only changed values", async () => {
    const loaded = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as {
      buildFixedPropertyDefaults: (definitions: readonly unknown[], fields: Readonly<Record<string, unknown>>) => Record<string, unknown>;
      buildFixedPropertyChanges: (definitions: readonly unknown[], values: Record<string, unknown>, current: Readonly<Record<string, unknown>>) => Record<string, unknown>;
    };
    const definitions = [
      { id: "title-id", key: "title", type: "text" },
      { id: "categories-id", key: "categories", type: "modules" },
      { id: "items-id", key: "items", type: "array", validation: { type: "array", items: { type: "text" } } },
    ];
    const category = { reference: "module.category", id: "11111111-1111-4111-8111-111111111111" };
    const current = { title: "Widget", categories: [category], items: ["One"] };
    const values = loaded.buildFixedPropertyDefaults(definitions, current);
    assert.equal(values.title, "Widget");
    assert.deepEqual(values.categories, [category]);
    assert.deepEqual(loaded.buildFixedPropertyChanges(definitions, values, current), {});
    assert.deepEqual(loaded.buildFixedPropertyChanges(definitions, { title: "New", categories: [] }, current), { title: "New", categories: [] });
  });

  it("saves a cleared point list and applies the same limits as theme settings", async () => {
    const loaded = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as {
      buildFixedPropertyChanges: (definitions: readonly unknown[], values: Record<string, unknown>, current: Readonly<Record<string, unknown>>) => Record<string, unknown>;
      validateCustomPropertyValues: (definitions: readonly unknown[], values: Record<string, unknown>) => readonly { type?: string }[];
    };
    const definition = { key: "positions", label: "Positions", type: "points", validation: { type: "points", area: "12:7", maxItems: 1 } };
    const position = { x: 30, y: 40 };
    const next = { positions: [] };
    assert.deepEqual(loaded.buildFixedPropertyChanges([definition], next, { positions: [position] }), next);
    assert.deepEqual(loaded.buildFixedPropertyChanges([definition], next, {}), {});
    assert.deepEqual(loaded.validateCustomPropertyValues([definition], { positions: [position] }), []);
    assert.deepEqual(loaded.validateCustomPropertyValues([definition], { positions: [position, position] }).map(({ type }) => type), ["maxItems"]);
    assert.deepEqual(loaded.validateCustomPropertyValues([{ ...definition, required: true }], next).map(({ type }) => type), ["required"]);
  });

  it("preserves an explicitly emptied point list inside a fixed object", async () => {
    const { buildFixedPropertyChanges } = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as typeof import("../src/features/cms/form/custom-property-values");
    const map = {
      key: "map",
      label: "Map",
      type: "object",
      validation: {
        type: "object",
        fields: [{
          key: "layer",
          type: "object",
          fields: [{ key: "markers", type: "points", area: "12:7" }],
        }],
      },
    } as Parameters<typeof buildFixedPropertyChanges>[0][number];
    const from = { map: { layer: { markers: [{ x: 10, y: 20 }] } } };
    const to = { map: { layer: { markers: [] } } };
    assert.deepEqual(buildFixedPropertyChanges([map], to, from), to);
    assert.deepEqual(buildFixedPropertyChanges([map], to, to), {});
    assert.deepEqual(buildFixedPropertyChanges([map], { map: { layer: {} } }, from), { map: null });
  });

  it("keeps a required fixed object when its last optional point is cleared", async () => {
    const { buildFixedPropertyChanges, validateCustomPropertyValues } = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as typeof import("../src/features/cms/form/custom-property-values");
    const map = {
      key: "map",
      label: "Map",
      type: "object",
      required: true,
      validation: {
        type: "object",
        fields: [{ key: "pin", type: "point", area: "12:7" }],
      },
    } as Parameters<typeof buildFixedPropertyChanges>[0][number];
    const cleared = { map: { pin: null } };
    assert.deepEqual(buildFixedPropertyChanges([map], cleared, { map: { pin: { x: 10, y: 20 } } }), cleared);
    assert.deepEqual(validateCustomPropertyValues([map], cleared), []);
    assert.deepEqual(buildFixedPropertyChanges([map], cleared, cleared), {});
  });

  it("distinguishes an unset optional fixed point list from an empty list", async () => {
    const { buildFixedPropertyDefaults, buildFixedPropertyChanges, validateCustomPropertyValues } = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as typeof import("../src/features/cms/form/custom-property-values");
    const markers = {
      key: "markers", label: "Markers", type: "points", required: false,
      validation: { type: "points", area: "12:7", minItems: 1 },
    } as Parameters<typeof buildFixedPropertyDefaults>[0][number];
    for (const stored of [{}, { markers: null }]) {
      const values = buildFixedPropertyDefaults([markers], stored);
      assert.deepEqual(validateCustomPropertyValues([markers], values), []);
      assert.deepEqual(buildFixedPropertyChanges([markers], values, stored), {});
    }
    const empty = buildFixedPropertyDefaults([markers], { markers: [] });
    assert.deepEqual(empty, { markers: [] });
    assert.deepEqual(validateCustomPropertyValues([markers], empty).map(({ type }) => type), ["minItems"]);
  });

  it("validates nested fixed coordinates before submitting their parent field", async () => {
    const { validateCustomPropertyValues } = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as typeof import("../src/features/cms/form/custom-property-values");
    const area = "12:7";
    const map = {
      key: "map", label: "Map", type: "object",
      validation: {
        type: "object",
        fields: [
          { key: "pin", type: "point", area },
          { key: "layers", type: "array", items: { type: "points", area, minItems: 1 } },
          { key: "tree", type: "tree", fields: [{ key: "markers", type: "points", area, maxItems: 1 }] },
        ],
      },
    } as Parameters<typeof validateCustomPropertyValues>[0][number];
    const pin = { x: 12, y: 34 };
    const invalid = { map: {
      pin: { x: 101, y: 0 },
      layers: [[], null],
      tree: [{ id: "1", children: [{ id: "1", markers: [pin, pin], children: [] }] }],
    } };
    assert.deepEqual(validateCustomPropertyValues([map], invalid).map(({ path, type }) => [path, type]), [
      ["map.pin", "value"], ["map.layers.0", "minItems"], ["map.layers.1", "required"],
      ["map.tree.0.children.0.markers", "maxItems"],
    ]);
    assert.deepEqual(validateCustomPropertyValues([map], { map: { pin: null, layers: [[pin]], tree: [] } }), []);
  });

  it("prefills declared coordinates for a new fixed entry without filling missing fields on edits", async () => {
    const { buildFixedPropertyDefaults, buildFixedPropertyChanges } = await server.ssrLoadModule("/features/cms/form/custom-property-values.ts") as typeof import("../src/features/cms/form/custom-property-values");
    const area = "12:7";
    const precise = { x: 10.075, y: 99.999 };
    const pin = { key: "pin", type: "point", area };
    const definitions = [
      { key: "position", label: "Position", type: "point", validation: { ...pin, default: precise } },
      { key: "markers", label: "Markers", type: "points", validation: { type: "points", area, default: [precise] } },
      { key: "map", label: "Map", type: "object", validation: { type: "object", fields: [pin], default: { pin: precise } } },
      { key: "unrelated", label: "Unrelated", type: "slider", validation: { type: "slider", default: 20 } },
    ] as Parameters<typeof buildFixedPropertyDefaults>[0];
    const rounded = { x: 10.08, y: 100 };
    const draft = buildFixedPropertyDefaults(definitions, {}, { usePointDefaults: true });
    const saved = { position: rounded, markers: [rounded], map: { pin: rounded } };
    assert.deepEqual(draft, { ...saved, unrelated: undefined });
    assert.deepEqual(buildFixedPropertyChanges(definitions, draft, {}), saved);
    assert.equal(buildFixedPropertyDefaults(definitions, {}).position, undefined);
    assert.deepEqual(buildFixedPropertyDefaults(definitions, { markers: [] }).markers, []);
    assert.deepEqual(precise, { x: 10.075, y: 99.999 });
  });

  it("rounds point defaults before inserting a theme component", async () => {
    const { readDefaults } = await server.ssrLoadModule("/features/cms/theme/data/settings.ts") as typeof import("../src/features/cms/theme/data/settings");
    const point = { x: 10.075, y: 99.999 };
    assert.deepEqual(readDefaults([{
      id: "positions",
      label: "Positions",
      type: "points",
      area: "12:7",
      default: [point],
    }, {
      id: "map",
      label: "Map",
      type: "object",
      default: { pin: point },
      fields: [{ id: "pin", label: "Pin", type: "point", area: "12:7", default: null }],
    }]), {
      positions: [{ x: 10.08, y: 100 }],
      map: { pin: { x: 10.08, y: 100 } },
    });
    assert.deepEqual(point, { x: 10.075, y: 99.999 });
  });

  it("places new points outside the original grid when every position is occupied", async () => {
    const { nextPoint, pointFromOffset } = await server.ssrLoadModule("/features/cms/form/point-area.ts") as typeof import("../src/features/cms/form/point-area");
    const area = { width: 1600, height: 1000 };
    const points = Array.from({ length: 49 }, (_, index) => ({ x: (index % 7 + 1) * 12.5, y: (Math.floor(index / 7) + 1) * 12.5 }));
    const added = nextPoint(points, area);
    assert.equal(points.some(({ x, y }) => added.x === x && added.y === y), false);
    assert.deepEqual(pointFromOffset(1600, -1000, area, { x: 30, y: 40 }), { x: 100, y: 0 });
  });

  it("ignores editor paragraphs and fields hidden by visibleWhen", () => {
    const match = matchCmsSettingSummary(
      [
        setting({ type: "paragraph", id: "help", content: "Editor copy" }),
        setting({ type: "text", id: "title", label: "Title" }),
        setting({
          type: "text",
          id: "secret",
          label: "Secret",
          visibleWhen: { all: [{ field: "title", operator: "eq", value: "show" }] },
        }),
        setting({ type: "number", id: "weight", label: "Weight" }),
      ],
      { title: "Hero", secret: "Hidden", weight: 2 },
    );
    assert.equal(match.title, "Hero");
    assert.equal(match.moreFields, 0);
    assert.deepEqual(match.details.map((detail) => detail.kind === "text" ? detail.text : ""), ["2"]);
  });

  it("formats a price and reads a module image from a link", () => {
    const priced = matchCmsSettingSummary(
      [setting({ type: "price", id: "amount", label: "Amount" })],
      { amount: 12 },
    );
    assert.equal(priced.details[0]?.kind === "text" ? priced.details[0].text : "", "12.00");

    const refs = summaryModuleImageRefs(
      [setting({
        type: "link",
        id: "link",
        label: "Link",
      })],
      { link: { target: "_self", reference: "module.article", id: "entry-1" } },
    );
    assert.deepEqual(refs, [{ reference: "article", id: "entry-1" }]);
  });

  it("reads a module image from a scalar list of modules or links", () => {
    const modules = summaryModuleImageRefs(
      [setting({
        type: "array",
        id: "entries",
        label: "Entries",
        itemValue: setting({ type: "module", id: "value", label: "Entry" }),
      })],
      { entries: [{ reference: "module.article", id: "entry-1" }, { reference: "module.article", id: "entry-2" }] },
    );
    assert.deepEqual(modules, [
      { reference: "article", id: "entry-1" },
      { reference: "article", id: "entry-2" },
    ]);

    const links = summaryModuleImageRefs(
      [setting({
        type: "array",
        id: "links",
        label: "Links",
        itemValue: setting({ type: "link", id: "value", label: "Link" }),
      })],
      { links: [{ target: "_self", reference: "module.article", id: "entry-3" }, { target: "_self", reference: "asset.link", id: "home" }] },
    );
    assert.deepEqual(links, [{ reference: "article", id: "entry-3" }]);
  });

  it("keeps later collection items available for the module image", () => {
    const refs = summaryModuleImageRefs(
      [setting({
        type: "array",
        id: "blocks",
        label: "Blocks",
        items: {
          type: "object",
          fields: [setting({ type: "module", id: "entry", label: "Entry" })],
        },
      })],
      {
        blocks: [
          { entry: { reference: "module.article", id: "first" } },
          { entry: { reference: "module.article", id: "later" } },
        ],
      },
    );
    assert.deepEqual(refs, [
      { reference: "article", id: "first" },
      { reference: "article", id: "later" },
    ]);
  });

  it("reads a nested tree node's title, image, and module", () => {
    const fields = [setting({
      type: "tree",
      id: "items",
      label: "Items",
      fields: [
        setting({ type: "text", id: "title", label: "Title" }),
        setting({ type: "image", id: "image", label: "Image" }),
        setting({ type: "module", id: "entry", label: "Entry" }),
      ],
    })];
    const value = {
      items: [{
        children: [{
          title: "Nested",
          image: asset("child"),
          entry: { reference: "module.article", id: "child-entry" },
          children: [],
        }],
      }],
    };
    const match = matchCmsSettingSummary(fields, value);
    assert.equal(match.title, "Nested (+1)");
    assert.equal(match.imageId, "child");
    assert.deepEqual(summaryModuleImageRefs(fields, value), [{ reference: "article", id: "child-entry" }]);
  });

  it("uses the first collection item that has a title or image", () => {
    const match = matchCmsSettingSummary(
      [setting({
        type: "array",
        id: "blocks",
        label: "Blocks",
        items: {
          type: "object",
          fields: [
            setting({ type: "text", id: "title", label: "Title" }),
            setting({ type: "image", id: "image", label: "Image" }),
          ],
        },
      })],
      {
        blocks: [
          {},
          { image: asset("later") },
          { title: "Next" },
        ],
      },
    );
    assert.equal(match.title, "Next (+2)");
    assert.equal(match.imageId, "later");
  });

  it("keeps the extra item count when a collection supplies the card title", () => {
    const match = matchCmsSettingSummary(
      [setting({
        type: "array",
        id: "blocks",
        label: "Blocks",
        items: {
          type: "object",
          fields: [setting({ type: "text", id: "title", label: "Title" })],
        },
      })],
      { blocks: [{ title: "Intro" }, { title: "Next" }, { title: "Last" }] },
    );
    assert.equal(match.title, "Intro (+2)");
    assert.equal(match.moreFields, 0);
    assert.deepEqual(match.details, []);
  });

  it("counts every asset in a plural image field", () => {
    const gallery = setting({ type: "images", id: "gallery", label: "Gallery" });
    const lifted = matchCmsSettingSummary([gallery], {
      gallery: [asset("a"), asset("b"), asset("c")],
    });
    assert.equal(lifted.imageId, "a");
    assert.equal(lifted.details[0]?.kind === "text" ? lifted.details[0].text : "", "3");
    assert.equal(lifted.moreFields, 0);

    const beside = matchCmsSettingSummary(
      [setting({ type: "image", id: "image", label: "Image" }), gallery],
      { image: asset("cover"), gallery: [asset("a"), asset("b")] },
    );
    assert.equal(beside.imageId, "cover");
    assert.equal(beside.details[0]?.kind === "text" ? beside.details[0].text : "", "2");
    assert.equal(beside.moreFields, 0);
  });

  it("uses the first image in a scalar image list and counts the rest", () => {
    const shots = setting({
      type: "array",
      id: "shots",
      label: "Shots",
      itemValue: setting({ type: "image", id: "value", label: "Shots" }),
    });
    const lifted = matchCmsSettingSummary([shots], {
      shots: [asset("a"), asset("b"), asset("c")],
    });
    assert.equal(lifted.imageId, "a");
    assert.equal(lifted.details[0]?.kind === "text" ? lifted.details[0].text : "", "3");
    assert.equal(lifted.moreFields, 0);

    const beside = matchCmsSettingSummary(
      [setting({ type: "image", id: "image", label: "Image" }), shots],
      { image: asset("cover"), shots: [asset("a"), asset("b")] },
    );
    assert.equal(beside.imageId, "cover");
    assert.equal(beside.details[0]?.kind === "text" ? beside.details[0].text : "", "2");
    assert.equal(beside.moreFields, 0);
  });

  it("resolves a scalar list of links", () => {
    const match = matchCmsSettingSummary(
      [setting({
        type: "array",
        id: "links",
        label: "Links",
        itemValue: setting({ type: "link", id: "value", label: "Links" }),
      })],
      { links: [{ target: "_self", reference: "asset.link", id: "home" }, { target: "_self", reference: "module.article", id: "entry-1" }] },
    );
    assert.deepEqual(match.details.map((detail) => detail.kind), ["link"]);
    assert.equal(match.moreFields, 0);
  });

  it("counts a scalar audio list without using it as the card image", () => {
    const match = matchCmsSettingSummary(
      [setting({
        type: "array",
        id: "clips",
        label: "Clips",
        itemValue: setting({ type: "audio", id: "value", label: "Clips" }),
      })],
      { clips: [{ reference: "asset.audio", id: "a" }, { reference: "asset.audio", id: "b" }] },
    );
    assert.equal(match.imageId, undefined);
    assert.equal(match.details[0]?.kind === "text" ? match.details[0].text : "", "2");
    assert.equal(match.moreFields, 0);
  });

  it("uses select labels in a scalar list", () => {
    const match = matchCmsSettingSummary(
      [setting({
        type: "array",
        id: "states",
        label: "States",
        itemValue: setting({
          type: "select",
          id: "value",
          label: "State",
          options: [{ label: "Published", value: "published" }, { label: "Draft", value: "draft" }],
        }),
      })],
      { states: ["published", "draft"] },
    );
    assert.equal(match.details[0]?.kind === "text" ? match.details[0].text : "", "Published (+1)");
    assert.equal(match.moreFields, 0);
  });

  it("counts stored rows in a table field", () => {
    const match = matchCmsSettingSummary(
      [setting({ type: "table", id: "grid", label: "Grid", columns: ["A", "B"] })],
      { grid: [["1", "2"], ["3", "4"], ["x"]] },
    );
    assert.equal(match.details[0]?.kind === "text" ? match.details[0].text : "", "2");
    assert.equal(match.moreFields, 0);
  });

  it("counts table rows against columns named by a sibling field", () => {
    const named = matchCmsSettingSummary(
      [setting({ type: "table", id: "grid", label: "Grid", columnForm: "sizes" })],
      { sizes: ["S", "M"], grid: [["1", "2"], ["x"], ["3", "4"]] },
    );
    assert.equal(named.details[0]?.kind === "text" ? named.details[0].text : "", "2");
    const labeled = matchCmsSettingSummary(
      [setting({ type: "table", id: "grid", label: "Grid", columnForm: "sizes.label" })],
      { sizes: [{ label: "S" }, { label: "M" }], grid: [["1", "2"], ["x"]] },
    );
    assert.equal(labeled.details[0]?.kind === "text" ? labeled.details[0].text : "", "1");
  });

  it("shows a stored datetime in the picker wall-clock form", () => {
    const stored = matchCmsSettingSummary(
      [setting({ type: "datetime", id: "when", label: "When" })],
      { when: "2026-09-01T09:30:00Z" },
    );
    assert.equal(stored.details[0]?.kind === "text" ? stored.details[0].text : "", "2026-09-01 09:30:00");
    const wall = matchCmsSettingSummary(
      [setting({ type: "datetime", id: "when", label: "When" })],
      { when: "2026-09-01 09:30" },
    );
    assert.equal(wall.details[0]?.kind === "text" ? wall.details[0].text : "", "2026-09-01 09:30");
    const list = matchCmsSettingSummary(
      [setting({
        type: "array",
        id: "when",
        label: "When",
        itemValue: setting({ type: "datetime", id: "value", label: "When" }),
      })],
      { when: ["2026-09-01T09:30:00Z", "2026-09-02 10:00"] },
    );
    assert.equal(list.details[0]?.kind === "text" ? list.details[0].text : "", "2026-09-01 09:30:00 (+1)");
  });

  it("summarizes a primitive list stored on an array field", () => {
    const match = matchCmsSettingSummary(
      [setting({ type: "array", id: "notes", label: "Notes" })],
      { notes: ["Alpha", "Beta"] },
    );
    assert.equal(match.details[0]?.kind === "text" ? match.details[0].text : "", "Alpha (+1)");
  });
});
