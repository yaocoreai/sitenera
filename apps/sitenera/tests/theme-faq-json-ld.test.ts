import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeFaqJsonLd, splitFaqJsonLd } from "../../../packages/platform/theme/faq/json-ld.ts";
import { prepareFaqPage } from "../../../packages/platform/theme/faq/page.ts";
import { mockPage } from "@sitenera/demo/mock";
import { pageSeoHead, seoHead } from "../../../packages/platform/theme/seo.ts";
import { getSeoProfiles } from "../../../packages/service/features/cms/seo/profiles.ts";

function question(name: string, text: string) {
  return { "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text } };
}

test("FAQ JSON-LD deduplicates complete questions and escapes literal answer text", () => {
  const webPage = JSON.stringify({ "@type": "WebPage", name: "Support" });
  const literal = "Read {{value}} and </script>.";
  assert.deepEqual(mergeFaqJsonLd([webPage], []), [webPage]);
  const [unchanged, block] = mergeFaqJsonLd([webPage], [
    { question: "Use  a template?", answer: literal },
    { question: " use a template? ", answer: "Another copy" },
    { question: "Missing answer?", answer: " " },
    { question: "", answer: "Missing question" },
  ]);
  assert.equal(unchanged, webPage);
  assert.doesNotMatch(block!, /<\/script>/i);
  assert.deepEqual(JSON.parse(block!), {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [question("Use  a template?", literal)],
  });
});

test("manual FAQ graphs, linked questions and other structured data survive page-level merging", () => {
  const linked = { ...question("How do I start?", "Old answer"), "@id": "#start" };
  const manualOnly = question("Where are the hours?", "On the contact page.");
  const organization = { "@type": "Organization", name: "Example Co" };
  const blocks = [
    { "@context": "https://schema.org", "@graph": [
      { "@type": ["WebPage", "FAQPage"], "@id": "#faq", name: "Support", mainEntity: [{ "@id": "#start" }] },
      linked,
      organization,
    ] },
    { "@type": "https://schema.org/FAQPage", mainEntity: [manualOnly, question("How do I start?", "Duplicate")] },
    { "@type": "Product", name: "Widget" },
  ].map((item) => JSON.stringify(item));

  const output = mergeFaqJsonLd(blocks, [
    { question: "How do I start?", answer: "Use the current instructions." },
    { question: "Can I ask another question?", answer: "Yes." },
  ]).map((block) => JSON.parse(block));
  assert.deepEqual(output, [
    { "@context": "https://schema.org", "@graph": [
      { "@type": ["WebPage", "FAQPage"], "@id": "#faq", name: "Support", mainEntity: [
        { "@id": "#start" }, manualOnly, question("Can I ask another question?", "Yes."),
      ] },
      { ...question("How do I start?", "Use the current instructions."), "@id": "#start" },
      organization,
    ] },
    { "@type": "Product", name: "Widget" },
  ]);
});

test("manual-only FAQ retains its metadata and merges single-object main entities", () => {
  const faq = { "@context": "https://schema.org", "@type": "FAQPage", "@id": "#help", name: "Help" };
  const first = question("One?", "One.");
  const next = question("Two?", "Two.");
  const blocks = [
    JSON.stringify({ ...faq, mainEntity: first }),
    JSON.stringify({ "@type": "FAQPage", mainEntity: [first, next] }),
  ];
  assert.deepEqual(mergeFaqJsonLd(blocks, []).map((block) => JSON.parse(block)), [
    { ...faq, mainEntity: [first, next] },
  ]);
});

test("the FAQ SEO starter emits a FAQPage only when merged questions are present", () => {
  const profile = getSeoProfiles().profiles.find((item) => item.key === "faq");
  assert.ok(profile);
  const page = prepareFaqPage(mockPage({ seo: profile.starter }));
  const { manualBlocks, documentUrl } = page.jsonLd;
  assert.deepEqual(mergeFaqJsonLd(manualBlocks, [], documentUrl), []);
  const [block] = mergeFaqJsonLd(manualBlocks, [{ question: "How?", answer: "Like this." }], documentUrl);
  assert.deepEqual(JSON.parse(block!), {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [question("How?", "Like this.")],
  });
});

test("omitting an empty FAQ type preserves other types and their references", () => {
  const url = "https://example.test/help";
  const page = { "@type": ["WebPage", "FAQPage"], "@id": "#page", name: "Help" };
  const article = { "@type": "Article", mainEntityOfPage: { "@id": "#page" } };
  const graph = { "@context": "https://schema.org", "@graph": [page, article] };
  const [block] = mergeFaqJsonLd([JSON.stringify(graph)], [], url);
  assert.deepEqual(JSON.parse(block!)["@graph"], [{ ...page, "@type": "WebPage" }, article]);
});

test("FAQ resolves linked questions against the requested URL and their original graph base", () => {
  const href = "https://example.test/help?topic=start";
  const rootQuestion = { ...question("How do I start?", "Old instructions."), "@id": "#start" };
  const movedQuestion = { ...question("Where are the hours?", "On the contact page."), "@id": "#hours" };
  const payload = mockPage({ route: { url: href }, seo: { canonical: "/canonical-help", jsonLd: [
    { "@graph": [
      { "@type": "FAQPage", mainEntity: { "@id": href + "#start" } },
      rootQuestion,
    ] },
    { "@context": ["https://schema.org", { "@base": "https://example.test/other" }], "@graph": [
      { "@type": "FAQPage", mainEntity: { "@id": "#hours" } },
      movedQuestion,
    ] },
  ] } });

  const [local, remote] = mergeFaqJsonLd(seoHead(payload).jsonLd, [
    { question: "How do I start?", answer: "Use the current instructions." },
    { question: "Where are the hours?", answer: "Read the updated contact page." },
  ], payload.route.url).map((block) => JSON.parse(block));
  assert.deepEqual(local["@graph"], [
    { "@type": "FAQPage", mainEntity: [
      { "@id": href + "#start" },
      { "@id": "https://example.test/other#hours" },
    ] },
    { ...rootQuestion, acceptedAnswer: question("", "Use the current instructions.").acceptedAnswer },
  ]);
  assert.deepEqual(remote["@graph"], [
    { ...movedQuestion, acceptedAnswer: question("", "Read the updated contact page.").acceptedAnswer },
  ]);
});

test("FAQ consolidation preserves references to the merged page", () => {
  const url = "https://example.test/help";
  const topic = { "@type": "Article", mainEntityOfPage: { "@id": url + "#secondary" } };
  const primary = { "@type": "FAQPage", "@id": "#primary", mainEntity: question("One?", "One.") };
  const secondary = { "@type": "FAQPage", "@id": "#secondary", mainEntity: question("Two?", "Two.") };
  const graph = { "@context": "https://schema.org", "@graph": [topic, primary, secondary] };
  const [merged] = mergeFaqJsonLd([JSON.stringify(graph)], [], url);
  assert.deepEqual(JSON.parse(merged!)["@graph"], [
    { ...topic, mainEntityOfPage: { "@id": url + "#primary" } },
    { ...primary, mainEntity: [primary.mainEntity, secondary.mainEntity] },
  ]);
});

test("linked manual answers retain their ID and metadata when updated from the rendered FAQ", () => {
  const url = "https://example.test/help";
  const linkedAnswer = { "@type": "Answer", "@id": "#answer", text: "Old answer", url: "/help/details" };
  const faq = { "@type": "FAQPage", mainEntity: { "@type": "Question", name: "How?", acceptedAnswer: { "@id": url + "#answer" } } };
  const related = { "@type": "Article", mentions: { "@id": "#answer" } };
  const payload = mockPage({ path: "/help", route: { baseUrl: "https://example.test" }, seo: {
    jsonLd: [faq, linkedAnswer, related],
  } });
  const prepared = prepareFaqPage(payload);
  assert.deepEqual(mergeFaqJsonLd(prepared.jsonLd.manualBlocks, [
    { question: "How?", answer: "Current answer" },
  ], prepared.jsonLd.documentUrl).map((block) => JSON.parse(block)), [
    { "@context": "https://schema.org", ...faq, mainEntity: [faq.mainEntity] },
    { "@context": "https://schema.org", ...linkedAnswer, text: "Current answer" },
    JSON.parse(seoHead(payload).jsonLd[2]!),
  ]);
});

test("the same identified question declared in more than one block receives the rendered answer", () => {
  const url = "https://example.test/help";
  const id = url + "#how";
  const inPage = { ...question("How?", "Old inline answer"), "@id": "#how" };
  const elsewhere = { ...question("How?", "Old linked answer"), "@id": id, url: "/help/details" };
  const faq = { "@type": "FAQPage", mainEntity: [inPage, { "@id": id }] };
  const output = mergeFaqJsonLd([faq, elsewhere].map((node) => JSON.stringify(node)), [
    { question: "How?", answer: "Current answer" },
  ], url).map((block) => JSON.parse(block));
  assert.deepEqual(output, [
    { ...faq, mainEntity: [{ ...question("How?", "Current answer"), "@id": "#how" }] },
    { ...elsewhere, acceptedAnswer: question("", "Current answer").acceptedAnswer },
  ]);
});

test("updating a rendered question does not overwrite an answer shared by another manual question", () => {
  const url = "https://example.test/help";
  const shared = { "@type": "Answer", "@id": "#answer", text: "Shared answer" };
  const rendered = { "@type": "Question", name: "How?", acceptedAnswer: shared };
  const manual = { "@type": "Question", name: "Where?", acceptedAnswer: { "@id": "#answer" } };
  const faq = { "@type": "FAQPage", mainEntity: [rendered, manual] };
  const graph = { "@graph": [faq, shared] };
  const [block] = mergeFaqJsonLd([JSON.stringify(graph)], [{ question: "How?", answer: "Current answer" }], url);
  assert.deepEqual(JSON.parse(block!)["@graph"], [
    { ...faq, mainEntity: [question("How?", "Current answer"), manual] },
    shared,
  ]);
  const [inlineOnly] = mergeFaqJsonLd([JSON.stringify(faq)], [{ question: "How?", answer: "Current answer" }], url);
  assert.deepEqual(JSON.parse(inlineOnly!).mainEntity, [
    { ...question("How?", "Current answer"), "@included": [shared] },
    manual,
  ]);
});

test("a nested manual FAQ becomes a reference when merged into another FAQPage", () => {
  const url = "https://example.test/help";
  const primary = { "@type": "FAQPage", "@id": "#first", mainEntity: question("One?", "One.") };
  const nested = { "@type": "FAQPage", "@id": "#embedded", mainEntity: question("Two?", "Two.") };
  const article = { "@type": "Article", mainEntityOfPage: nested };
  const output = mergeFaqJsonLd([primary, article].map((node) => JSON.stringify(node)), [], url)
    .map((block) => JSON.parse(block));
  assert.deepEqual(output, [
    { ...primary, mainEntity: [primary.mainEntity, nested.mainEntity] },
    { ...article, mainEntityOfPage: { "@id": url + "#first" } },
  ]);
});

test("removing a duplicate FAQ keeps the nodes defined in its included block", () => {
  const url = "https://example.test/help";
  const context = ["https://schema.org", { "@base": "/manual" }];
  const primary = { "@type": "FAQPage", "@id": "#faq", mainEntity: question("First?", "First.") };
  const linked = { ...question("How?", "Stale answer"), "@id": "#question" };
  const copy = { "@context": context, "@type": "FAQPage", "@id": "#copy", mainEntity: { "@id": "#question" }, "@included": linked };
  const output = mergeFaqJsonLd([primary, copy].map((node) => JSON.stringify(node)), [
    { question: "How?", answer: "Current answer" },
  ], url).map((block) => JSON.parse(block));
  assert.deepEqual(output, [
    { ...primary, mainEntity: [primary.mainEntity, { "@id": "https://example.test/manual#question" }] },
    { "@context": context, "@included": { ...linked, acceptedAnswer: question("", "Current answer").acceptedAnswer } },
  ]);
  const article = { "@type": "Article", mainEntityOfPage: copy };
  const embedded = mergeFaqJsonLd([primary, article].map((node) => JSON.stringify(node)), [], url)
    .map((block) => JSON.parse(block));
  assert.deepEqual(embedded, [
    { ...primary, mainEntity: [primary.mainEntity, { "@id": "https://example.test/manual#question" }] },
    { ...article, mainEntityOfPage: { "@id": url + "#faq", "@context": context, "@included": linked } },
  ]);
});

test("a question moved between FAQ graphs retains inherited term mappings and its local context", () => {
  const url = "https://example.test/help";
  const schema = "https://schema.org";
  const terms = { help: "https://schema.org/", reviewer: "https://example.test/reviewer" };
  const localTerms = { topic: "https://example.test/topic" };
  const primary = { "@context": schema, "@type": "FAQPage", mainEntity: question("First?", "First.") };
  const linked = {
    "@context": localTerms,
    "@type": "help:Question",
    name: "How?",
    reviewer: "Support",
    topic: "Setup",
    acceptedAnswer: { "@type": "help:Answer", text: "Old answer" },
  };
  const secondary = { "@context": [schema, terms], "@graph": [{ "@type": "FAQPage", mainEntity: linked }] };
  const [block] = mergeFaqJsonLd([primary, secondary].map((node) => JSON.stringify(node)), [
    { question: "How?", answer: "Current answer" },
  ], url);
  assert.deepEqual(JSON.parse(block!), {
    ...primary,
    mainEntity: [
      primary.mainEntity,
      { ...linked, "@context": [schema, terms, localTerms], acceptedAnswer: { "@type": "help:Answer", text: "Current answer" } },
    ],
  });
});

test("Schema.org prefixed and absolute FAQ properties participate in the same page merge", () => {
  const url = "https://example.test/help";
  for (const prefix of ["schema:", "https://schema.org/", "http://schema.org/"]) {
    const mainEntity = prefix + "mainEntity";
    const acceptedAnswer = prefix + "acceptedAnswer";
    const name = prefix + "name";
    const answerText = prefix + "text";
    const existing = {
      "@type": prefix + "Question",
      "@id": "#how",
      [name]: "How?",
      [acceptedAnswer]: { "@id": "#answer" },
    };
    const context = { schema: "https://schema.org/" };
    const linked = { "@context": context, "@type": prefix + "Answer", "@id": "#answer", [answerText]: "Old answer" };
    const faq = { "@context": context, "@type": prefix + "FAQPage", [mainEntity]: existing };
    const output = mergeFaqJsonLd([faq, linked].map(node => JSON.stringify(node)), [
      { question: "How?", answer: "Current answer" },
      { question: "Where?", answer: "Here." },
    ], url).map(block => JSON.parse(block));
    assert.deepEqual(output, [
      { ...faq, [mainEntity]: [
        existing,
        { "@type": prefix + "Question", [name]: "Where?", [acceptedAnswer]: { "@type": prefix + "Answer", [answerText]: "Here." } },
      ] },
      { ...linked, [answerText]: "Current answer" },
    ], prefix);
  }
});

test("only FAQ graphs and their linked data move out of the head", () => {
  const url = "https://example.test/help";
  const product = { "@type": "Product", "@id": "#product", name: "Widget" };
  const faq = { "@type": "FAQPage", "@id": "#faq", mainEntity: { "@id": url + "#start" } };
  const linkedQuestion = { ...question("How?", "Old answer"), "@id": "#start" };
  const linkedArticle = { "@type": "Article", mainEntityOfPage: { "@id": "#faq" } };
  const other = { "@type": "Organization", name: "Other" };
  const blocks = [product, faq, linkedQuestion, linkedArticle, other].map((item) => JSON.stringify(item));
  const { head, body } = splitFaqJsonLd(blocks, url);
  assert.deepEqual(head, [blocks[0], blocks[4]]);
  assert.deepEqual(body, blocks.slice(1, 4));
  assert.deepEqual(mergeFaqJsonLd(body, [{ question: "How?", answer: "Current answer" }], url).map((block) => JSON.parse(block)), [
    { ...faq, mainEntity: [faq.mainEntity] },
    { ...linkedQuestion, acceptedAnswer: question("", "Current answer").acceptedAnswer },
    linkedArticle,
  ]);
});

test("page FAQ preparation preserves SEO metadata and resolves related blocks against the request URL", () => {
  const requestUrl = "https://example.test/help?topic=setup";
  const product = { "@type": "Product", "@id": "#product", name: "Widget" };
  const faq = { "@type": "FAQPage", mainEntity: { "@id": requestUrl + "#setup" } };
  const linkedQuestion = { ...question("How?", "Old answer"), "@id": "#setup" };
  const mock = mockPage({ path: "/help", route: { baseUrl: "https://example.test" }, seo: {
    title: "Help",
    description: "Setup instructions.",
    canonical: "/guide",
    jsonLd: [product, faq, linkedQuestion],
  } });
  const payload = { ...mock, route: { ...mock.route, requestUrl } };
  const original = seoHead(payload);
  const prepared = prepareFaqPage(payload);

  assert.equal(prepared.jsonLd.documentUrl, requestUrl);
  assert.deepEqual(prepared.jsonLd.manualBlocks, original.jsonLd.slice(1));
  assert.deepEqual(pageSeoHead(prepared.seoPayload), { ...original, jsonLd: original.jsonLd.slice(0, 1) });
  assert.deepEqual(pageSeoHead(payload), original);
  const output = mergeFaqJsonLd(prepared.jsonLd.manualBlocks, [
    { question: "How?", answer: "Current answer" },
    { question: "How?", answer: "Duplicate" },
  ], prepared.jsonLd.documentUrl).map((block) => JSON.parse(block));
  assert.deepEqual(output.map((node) => node["@type"]), ["FAQPage", "Question"]);
  assert.deepEqual(output[0].mainEntity, [faq.mainEntity]);
  assert.equal(output[1].acceptedAnswer.text, "Current answer");
});
