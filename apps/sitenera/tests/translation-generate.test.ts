import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AI, AIRunResult } from "@service/common/ai/contracts.ts";
import { AIAgentDisabledError, AINotConfiguredError, AIProviderDisabledError } from "@service/common/ai/errors.ts";
import { generateTranslation, requestTranslation } from "@service/common/translation/generate.ts";
import { alignTranslation, protectTranslationLiterals, TranslationShapeError } from "@service/common/translation/shape.ts";
import { TranslationValidationError } from "@service/common/translation/service.ts";

function agent(run: AI["run"]): Pick<AI, "run"> {
  return { run };
}

function translated(value: unknown): AIRunResult {
  return {
    text: JSON.stringify(value),
    json: value as AIRunResult["json"],
    model: "test",
    finishReason: "stop",
    usage: {},
    steps: [],
  };
}

describe("translation generate", () => {
  it("retains literal JSON keys that also name object prototype properties", () => {
    const source = JSON.parse('{"__proto__":{"text":"Name"},"constructor":"Title"}');
    const target = JSON.parse('{"__proto__":{"text":"\u540d\u524d"},"constructor":"\u898b\u51fa\u3057"}');
    assert.deepEqual(alignTranslation(source, target), target);
  });

  it("rejects erased or invented text and preserves formatting-only fields", async () => {
    const input = { sourceLocale: "en", targetLocale: "ja", value: { title: "Contact", suffix: " " } };
    for (const response of [{ title: " ", suffix: " " }, { title: "\u304a\u554f\u3044\u5408\u308f\u305b", suffix: "extra" }]) {
      await assert.rejects(requestTranslation(agent(async () => translated(response)), input, {
        beforePart: async () => {},
      }), /changed whether a text field is empty/);
    }
    assert.deepEqual(await generateTranslation(agent(async () => translated({ title: "\u304a\u554f\u3044\u5408\u308f\u305b", suffix: "" })), input),
      { value: { title: "\u304a\u554f\u3044\u5408\u308f\u305b", suffix: " " }, synced: false });
  });

  it("returns the agent JSON when the translation agent is configured", async () => {
    let prompt = "";
    const result = await generateTranslation(agent(async (input) => {
      prompt = input.prompt ?? "";
      return translated({ title: "\u6e2f\u6e7e" });
    }), {
      sourceLocale: "en",
      targetLocale: "zh-CN",
      value: { title: "Harbor" },
      previous: { title: "\u65e7\u6e2f" },
    });
    assert.equal(result.synced, false);
    assert.deepEqual(result.value, { title: "\u6e2f\u6e7e" });
    const message = JSON.parse(prompt) as { sourceLocale: string; targetLocale: string; previous: unknown };
    assert.equal(message.sourceLocale, "en");
    assert.equal(message.targetLocale, "zh-cn");
    assert.deepEqual(message.previous, { title: "\u65e7\u6e2f" });
  });

  it("passes context and surviving previous paths", async () => {
    await generateTranslation(agent(async (input) => {
      const data = JSON.parse(input.prompt!);
      assert.equal(data.context, "Destination title");
      assert.deepEqual(data.previous, { title: "\u65e7\u6e2f" });
      return translated({ title: "\u6e2f\u6e7e", count: 2 });
    }), { sourceLocale: "en", targetLocale: "zh-CN", context: "Destination title",
      value: { title: "Harbor", count: 2 }, previous: { title: "\u65e7\u6e2f", obsolete: "Old" } });
  });

  it("checks placeholders, markdown destinations and technical quantities in translated leaves", () => {
    for (const [source, target] of [["Hello {name}", "Hello"], ["[Read](/a)", "[Lire](/b)"], ["60°C", "80°C"], ["10–60 °C", "30–60 °C"], ["4–20 mA", "4–24 mA"]]) {
      assert.throws(() => alignTranslation(source!, target!), TranslationShapeError);
    }
    assert.equal(alignTranslation("−20–60 °C, 4–20 mA", "4~20 mA\uff0c-20 \u81f3 60 ℃"), "4~20 mA\uff0c-20 \u81f3 60 ℃");
    assert.equal(alignTranslation("At 60 °C, see [Guide](/a)", "Voir [Guide](/a) à 60°C"), "Voir [Guide](/a) à 60°C");
  });

  it("rejects changes to adhesive specifications and contact links", () => {
    for (const [source, changed] of [
      ["145um", "150um"], ["4 N/cm", "5 N/cm"], ["140 N/25mm", "148 N/25mm"],
      ["10%", "12%"], ["mailto:sales@example.com", "mailto:other@example.com"],
      ['<a href="/contact">Ask</a>', '<a href="/other">\u76f8\u8ac7</a>'],
    ] as const) assert.throws(() => alignTranslation(source, changed), TranslationShapeError);
    assert.equal(alignTranslation("145um · 10%", "10\uff05・145 μm"), "10\uff05・145 μm");
  });

  it("protects complete roll sizes, film tolerances, release force and grammage", () => {
    for (const [source, changed] of [
      ["80*80mm", "57×80 mm"],
      ["12/17mm", "13/17 mm"],
      ["54 ± 3 μm", "55 ± 3 μm"],
      ["6–12 g/25 mm", "8–12 g/25 mm"],
      ["48 / 50 / 55 gsm", "49 / 50 / 55 gsm"],
    ] as const) {
      const protection = protectTranslationLiterals(source);
      assert.equal(protection.text, "{{literal1}}");
      assert.equal(protection.restore(protection.text), source);
      assert.throws(() => alignTranslation(source, changed), TranslationShapeError);
    }
    assert.equal(alignTranslation("80*80mm", "80 × 80 mm"), "80 × 80 mm");
  });

  it("retries a changed measurement once with protected literals and validates the retry", async () => {
    const input = {
      sourceLocale: "en", targetLocale: "es-mx",
      value: { specs: ["Available from 75 to 98 μm", "Width: 80*80mm"], count: 2 },
    };
    for (const invalidRetry of [false, true]) {
      let calls = 0;
      let leases = 0;
      const ai = agent(async ({ prompt }) => {
        const { value } = JSON.parse(prompt!);
        if (!calls++) return translated({ specs: ["Disponible de 75 a 98 μm", "Ancho: 80*80mm"], count: 2 });
        assert.deepEqual(value, { specs: ["Available from {{literal1}}", "Width: {{literal1}}"], count: 2 });
        return translated({ specs: ["Disponible en {{literal1}}", invalidRetry ? "Ancho: 80 mm" : "Ancho: {{literal1}}"], count: 2 });
      });
      const result = requestTranslation(ai, input, { async beforePart() { leases++; } });
      if (invalidRetry) {
        await assert.rejects(result, TranslationShapeError);
      } else {
        assert.deepEqual(await result, { specs: ["Disponible en 75 to 98 μm", "Ancho: 80*80mm"], count: 2 });
      }
      assert.equal(calls, 2);
      assert.equal(leases, 2);
    }
  });

  it("drops a previous value that does not match the source shape", async () => {
    let prompt = "";
    await generateTranslation(agent(async (input) => {
      prompt = input.prompt ?? "";
      return translated({ title: "\u6e2f\u6e7e" });
    }), {
      sourceLocale: "en",
      targetLocale: "zh-cn",
      value: { title: "Harbor" },
      previous: "\u65e7\u6e2f",
    });
    assert.equal("previous" in (JSON.parse(prompt) as object), false);
  });

  it("copies the source when translation AI is not configured or the agent is disabled", async () => {
    const source = { title: "Harbor" };
    const missing = await generateTranslation(agent(async () => {
      throw new AINotConfiguredError();
    }), { sourceLocale: "en", targetLocale: "fr", value: source });
    assert.equal(missing.synced, true);
    assert.deepEqual(missing.value, source);
    const disabled = await generateTranslation(agent(async () => {
      throw new AIAgentDisabledError("translation.translate");
    }), { sourceLocale: "en", targetLocale: "fr", value: source });
    assert.equal(disabled.synced, true);
    assert.deepEqual(disabled.value, source);
  });

  it("fails immediately when the provider is disabled", async () => {
    await assert.rejects(
      () => generateTranslation(agent(async () => {
        throw new AIProviderDisabledError("default");
      }), { sourceLocale: "en", targetLocale: "fr", value: { title: "Harbor" } }),
      (error: unknown) => error instanceof AIProviderDisabledError,
    );
  });

  it("keeps missing source paths and drops extra keys", async () => {
    const result = await generateTranslation(agent(async () => translated({
      title: "\u6e2f\u6e7e",
      extra: true,
    })), {
      sourceLocale: "en",
      targetLocale: "zh-cn",
      value: { title: "Harbor", count: 1, menus: ["Default"] },
    });
    assert.equal(result.synced, false);
    assert.deepEqual(result.value, { title: "\u6e2f\u6e7e", count: 1, menus: ["Default"] });
  });

  it("rejects a model result that changes a leaf type or omits every translation", async () => {
    assert.throws(
      () => alignTranslation({ title: "Harbor" }, { title: 1 }),
      (error: unknown) => error instanceof TranslationShapeError,
    );
    assert.throws(
      () => alignTranslation({ title: "Harbor", count: 1 }, { count: 2 }),
      (error: unknown) => error instanceof TranslationShapeError,
    );
    assert.throws(
      () => alignTranslation({ title: "Harbor" }, {}),
      (error: unknown) => error instanceof TranslationShapeError,
    );
    assert.deepEqual(
      alignTranslation([{ label: "Default" }, { label: "More" }], [{ label: "\u9ed8\u8ba4" }]),
      [{ label: "\u9ed8\u8ba4" }, { label: "More" }],
    );
  });

  it("rejects a target that matches the source and a result that changes the JSON shape", async () => {
    await assert.rejects(
      () => generateTranslation(agent(async () => translated({ title: "\u6e2f\u6e7e" })), {
        sourceLocale: "en",
        targetLocale: "EN",
        value: { title: "Harbor" },
      }),
      (error: unknown) => error instanceof TranslationValidationError,
    );
    await assert.rejects(
      () => generateTranslation(agent(async () => translated({ title: 1 })), {
        sourceLocale: "en",
        targetLocale: "zh-cn",
        value: { title: "Harbor" },
      }),
      (error: unknown) => error instanceof TranslationShapeError,
    );
  });
});

it("splits large queued documents and rejects missing fields before committing", async () => {
  const value = { items: Array.from({ length: 12 }, (_, i) => ({ label: "name " + i, text: "a".repeat(800) })) };
  const paths: string[] = [];
  let leases = 0;
  const options = { async beforePart() { leases++; } };
  const input = { sourceLocale: "en", targetLocale: "ja", value };
  const result = await requestTranslation(agent(async ({ prompt }) => {
    const part = JSON.parse(prompt!);
    paths.push(part.context);
    assert.ok(JSON.stringify(part.value).length <= 3000);
    return translated(part.value);
  }), input, options);
  assert.deepEqual(result, value);
  assert.ok(paths.length > 1);
  assert.equal(leases, paths.length);
  await assert.rejects(() => requestTranslation(agent(async () => translated({ label: "\u540d\u524d" })),
    { ...input, value: value.items[0]! }, options), TranslationShapeError);
});

it("translates rich text in keyed batches, preserves markup and recovers a missing key locally", async () => {
  const { projectRichTranslation } = await import("@service/features/cms/field/rich-translation.ts");
  const { registerTranslationDocumentProjector } = await import("@service/common/translation/parts.ts");
  registerTranslationDocumentProjector(projectRichTranslation);
  const text = "Use 25 mm widget at {{temperature}}. ";
  const content = Array.from({ length: 20 }, (_, index) => ({
    type: "paragraph", content: [{ type: "text", text: text + index, styles: { bold: true } }],
  }));
  const document = { content: [...content, { type: "image", props: { referenceKey: "m1" } }] };
  let calls = 0;
  const output = await requestTranslation(agent(async ({ prompt }) => {
    const { value } = JSON.parse(prompt!);
    assert.ok(Object.keys(value).every(key => /^t\d+$/.test(key)));
    if (!calls++) return translated({});
    return translated(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, (item as string).replace("Use", "\u4f7f\u7528")])));
  }), { sourceLocale: "en", targetLocale: "ja", context: "cms.field.example", value: document }, { async beforePart() {} });
  assert.equal(calls, 3);
  assert.deepEqual(output, { content: [...content.map(block => ({
    ...block, content: block.content.map(node => ({ ...node, text: node.text.replace("Use", "\u4f7f\u7528") })),
  })), document.content.at(-1)] });
  assert.equal(projectRichTranslation({ content: [{ type: "paragraph", props: { unknown: "Keep visible text" } }] }, "cms.field.example"), undefined);
});

it("detects rich text that needs translation while preserving generic document fallback", async () => {
  const { hasTranslationText } = await import("@service/features/cms/field/rich-translation.ts");
  const codeBlock = { type: "codeBlock", content: [{ type: "text", text: "const name = 'Ask';" }] };
  const paragraph = { type: "paragraph", id: "p1", content: [
    { type: "text", text: "   " },
    { type: "text", text: "getFactory()", styles: { code: true } },
    { type: "link", href: "/contact", target: "_blank" },
  ] };
  const image = { type: "image", props: { url: "/factory.jpg", provider: "local" } };
  assert.equal(hasTranslationText({ content: [paragraph, codeBlock, image] }), false);
  assert.equal(hasTranslationText({ content: [paragraph, codeBlock, { ...image, props: { ...image.props, assetAlt: "Factory" } }] }), true);
  assert.equal(hasTranslationText({ content: [{ type: "paragraph", props: { unknown: "Visible text" } }] }), true);
  assert.equal(hasTranslationText({ content: [{ type: "paragraph", content: ["Plain text"] }] }), true);
});

it("translates visible rich link labels while preserving destinations, editor IDs and code", async () => {
  const { projectRichTranslation } = await import("@service/features/cms/field/rich-translation.ts");
  const { registerTranslationDocumentProjector } = await import("@service/common/translation/parts.ts");
  registerTranslationDocumentProjector(projectRichTranslation);
  const link = { type: "link", href: "/contact?ref=product#form", target: "_blank", content: [{ type: "text", text: "Ask" }] };
  const code = { type: "codeBlock", props: { language: "ts" }, content: [{ type: "text", text: "const name = 'Ask';" }] };
  const image = { type: "image", props: { url: "/factory.jpg", provider: "local", assetAlt: "Factory" } };
  const inlineCode = { type: "text", text: "getFactory()", styles: { code: true } };
  const source = { content: [{ type: "paragraph", id: "p1", content: [link, inlineCode] }, code, image] };
  const ai = agent(async ({ prompt }) => {
    assert.deepEqual(JSON.parse(prompt!).value, { t0: "Ask", t1: "Factory" });
    return translated({ t0: "\u76f8\u8ac7", t1: "\u5de5\u5834" });
  });
  const input = { sourceLocale: "en", targetLocale: "ja", value: source };
  const result = await requestTranslation(ai, { ...input, context: "cms.field.rich" }, { requireComplete: true });
  assert.deepEqual((await generateTranslation(ai, input)).value, result);
  assert.deepEqual(result, { content: [
    { type: "paragraph", id: "p1", content: [{ ...link, content: [{ type: "text", text: "\u76f8\u8ac7" }] }, inlineCode] }, code,
    { ...image, props: { ...image.props, assetAlt: "\u5de5\u5834" } },
  ] });
});
