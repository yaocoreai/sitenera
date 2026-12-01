import { hasType, type productJsonLd, type Node } from "./product-json-ld.ts";
import { productGtins } from "./product-gtin.ts";
import { merchantListingRule, productSnippetEligibilityRule, productSnippetExemptionRule, productSnippetRecommendationsRule, type AuditRule } from "./rules.ts";
import { schemaImage } from "./rich-results.ts";

type Graph = ReturnType<typeof productJsonLd>["graphs"][number];

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function first(node: Node, key: string, graph: Graph) {
  return graph.values(node[key])[0];
}

function nameOf(node: Node, graph: Graph) {
  return (graph.values(node.name).map(text).find(Boolean) ?? "").replace(/\s+/gu, " ");
}

function groupCodes(value: unknown, graph: Graph) {
  return [...new Set(graph.values(value).map(text).filter(Boolean))];
}

function numericValue(value: unknown): number | undefined {
  const numeric = typeof value === "number" ? value
    : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text(value)) ? Number(value) : NaN;
  return Number.isFinite(numeric) ? numeric : undefined;
}

function isPrice(value: unknown) {
  const price = numericValue(value);
  return price !== undefined && price >= 0;
}

function isCount(value: unknown) {
  const count = numericValue(value);
  return count !== undefined && Number.isSafeInteger(count) && count > 0;
}

const currencies = new Set(Intl.supportedValuesOf("currency"));

function ratingIssue(node: Node, graph: Graph) {
  const rating = first(node, "ratingValue", graph);
  const raw = text(rating);
  const fraction = raw.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  const percentage = raw.endsWith("%") ? numericValue(raw.slice(0, -1)) : undefined;
  if (fraction) {
    const numerator = numericValue(fraction[1]);
    const denominator = numericValue(fraction[2]);
    return numerator !== undefined && denominator !== undefined && denominator > 0 && numerator <= denominator
      ? "" : "ratingValue must be within the stated scale";
  }
  if (percentage !== undefined) {
    return percentage >= 0 && percentage <= 100 ? "" : "ratingValue must be within the stated scale";
  }
  const value = numericValue(rating);
  if (value === undefined) return "ratingValue must be a number, fraction or percentage";
  const worst = numericValue(first(node, "worstRating", graph) ?? 1);
  const best = numericValue(first(node, "bestRating", graph) ?? 5);
  return worst !== undefined && best !== undefined && best >= worst && value >= worst && value <= best
    ? "" : "ratingValue must be within the rating scale";
}

function offerIssues(offer: Node, graph: Graph): string[] {
  if (hasType(offer, "AggregateOffer")) {
    return [
      ...(!isPrice(first(offer, "lowPrice", graph)) ? ["lowPrice must be a non-negative number"] : []),
      ...(!currencies.has(text(first(offer, "priceCurrency", graph))) ? ["priceCurrency must be an ISO 4217 code"] : []),
    ];
  }
  if (!hasType(offer, "Offer")) return ["expected Offer or AggregateOffer"];
  const price = first(offer, "price", graph);
  if (price !== undefined) return isPrice(price) ? [] : ["price must be a non-negative number"];
  for (const entry of graph.values(offer.priceSpecification)) {
    const specification = graph.resolve(entry);
    if (specification && isPrice(first(specification, "price", graph))) return [];
  }
  return ["price or priceSpecification.price must be a non-negative number"];
}

const availabilityValues = new Set([
  "BackOrder", "Discontinued", "InStock", "InStoreOnly", "LimitedAvailability", "OnlineOnly",
  "OutOfStock", "PreOrder", "PreSale", "SoldOut",
]);

function merchantListingIssues(product: Node, graph: Graph, base: string) {
  const offers = graph.values(product.offers);
  if (!offers.length) return [];
  const merchantOffers = offers.map(graph.resolve).filter(offer => offer && hasType(offer, "Offer") && !hasType(offer, "AggregateOffer"));
  const hasCurrency = (item: Node | undefined) => currencies.has(text(graph.values(item?.priceCurrency)[0]));
  const canList = merchantOffers.some(offer => {
    if (!offer) return false;
    const price = first(offer, "price", graph);
    if (price !== undefined) {
      return (numericValue(price) ?? 0) > 0 && hasCurrency(offer);
    }
    return graph.values(offer.priceSpecification).map(graph.resolve).some(detail => detail &&
      !graph.values(detail.priceType).length && !graph.values(detail.validForMemberTier).length &&
      (numericValue(first(detail, "price", graph)) ?? 0) > 0 && hasCurrency(detail));
  });
  return [
    ...(!graph.values(product.image).some(image => schemaImage(image, graph, base)) ? ["missing a valid image URL"] : []),
    ...(canList ? [] : ["provide an Offer with a positive price and ISO 4217 priceCurrency"]),
  ];
}

function offerRecommendations(offer: Node, graph: Graph, today: string) {
  const findings: string[] = [];
  if (hasType(offer, "AggregateOffer")) {
    const highPrice = first(offer, "highPrice", graph);
    const offerCount = first(offer, "offerCount", graph);
    const low = numericValue(first(offer, "lowPrice", graph))!;
    const high = numericValue(highPrice);
    if (highPrice !== undefined && (high === undefined || high < low)) {
      findings.push("highPrice must be a number at least as high as lowPrice");
    }
    if (offerCount !== undefined && !isCount(offerCount)) findings.push("offerCount must be a positive integer");
    return findings;
  }

  const currency = first(offer, "priceCurrency", graph);
  const hasDirectPrice = isPrice(first(offer, "price", graph));
  const specifications = graph.values(offer.priceSpecification).map(graph.resolve)
    .filter(specification => specification && (hasDirectPrice || isPrice(first(specification, "price", graph))));
  const currenciesInSpecification = specifications.flatMap(specification => graph.values(specification?.priceCurrency));
  const currencyValues = currency !== undefined ? [currency] : currenciesInSpecification;
  if (!currencyValues.some(value => currencies.has(text(value)))) {
    findings.push("priceCurrency should be an ISO 4217 code");
  }

  const availability = first(offer, "availability", graph);
  const availabilityName = text(availability) || text(graph.resolve(availability)?.["@id"]);
  if (!availabilityValues.has(availabilityName.replace(/^https?:\/\/schema\.org\/|^schema:/, ""))) {
    findings.push(availability === undefined ? "add availability when known" : "availability is not a supported ItemAvailability value");
  }

  const expiryValue = first(offer, "priceValidUntil", graph);
  if (expiryValue !== undefined) {
    const expires = text(expiryValue);
    const date = new Date(expires + "T00:00:00.000Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== expires) {
      findings.push("priceValidUntil should be an ISO 8601 date");
    } else if (expires < today) findings.push("priceValidUntil has expired (" + expires + ")");
  }
  return findings;
}

function aggregateRatingIssues(rating: Node, graph: Graph): string[] {
  if (!hasType(rating, "AggregateRating")) return ["expected AggregateRating"];
  const hasCount = [...graph.values(rating.ratingCount), ...graph.values(rating.reviewCount)].some(isCount);
  return [
    ratingIssue(rating, graph),
    ...(!hasCount ? ["ratingCount or reviewCount must be a positive integer"] : []),
  ].filter(Boolean);
}

function editorialNotes(review: Node, graph: Graph) {
  const statements = new Set<string>();
  const issues: string[] = [];
  const recommendations: string[] = [];
  let hasNotes = false;
  for (const field of ["positiveNotes", "negativeNotes"]) {
    for (const value of graph.values(review[field])) {
      hasNotes = true;
      const list = graph.resolve(value);
      if (!list || !hasType(list, "ItemList")) {
        issues.push(field + " must be an ItemList");
        continue;
      }
      const entries = graph.values(list.itemListElement);
      if (!entries.length) issues.push(field + ".itemListElement must contain named ListItems");
      for (const entry of entries) {
        const statement = graph.resolve(entry);
        const name = statement && hasType(statement, "ListItem") ? nameOf(statement, graph) : "";
        if (!statement || !name) {
          issues.push(field + ".itemListElement must contain named ListItems");
          continue;
        }
        statements.add(name.normalize("NFC"));
        if (!isCount(first(statement, "position", graph))) {
          recommendations.push(field + ".itemListElement.position should be a positive integer");
        }
      }
    }
  }
  const enough = statements.size >= 2;
  if (hasNotes && !enough) issues.push("positiveNotes and negativeNotes must contain at least two statements in total");
  return { enough, issues, recommendations };
}

function inspectReview(review: Node, graph: Graph) {
  if (!hasType(review, "Review")) return { issues: ["expected Review"], recommendations: [] };
  const authors = graph.values(review.author).map(graph.resolve);
  const hasAuthor = authors.some(author => author && (hasType(author, "Person") || hasType(author, "Organization")) &&
    graph.values(author.name).some(value => text(value).length > 0 && text(value).length < 100));
  const ratings = graph.values(review.reviewRating).map(graph.resolve);
  const ratingProblems = ratings.map(rating => rating && (hasType(rating, "Rating") || hasType(rating, "AggregateRating"))
    ? ratingIssue(rating, graph).replace(/^ratingValue/, "reviewRating.ratingValue") : "reviewRating must be a Rating");
  const notes = editorialNotes(review, graph);
  const hasRating = ratingProblems.some(problem => !problem);
  const ratingIssues = ratingProblems.length
    ? ratingProblems
    : ["reviewRating must be a Rating"];
  return {
    issues: [
      ...(!hasAuthor ? ["author must be a Person or Organization with a name under 100 characters"] : []),
      ...(!hasRating && !notes.enough ? [...ratingIssues, ...notes.issues] : []),
    ],
    recommendations: [
      ...notes.issues,
      ...notes.recommendations,
      ...ratingProblems.filter(Boolean),
    ],
  };
}

const variantLinkFields = new Set(["@type", "@id", "url", "isVariantOf", "inProductGroupWithID"]);

function linksToOtherVariant(product: Node, graph: Graph, page: URL, groups: Set<Node>) {
  if (!Object.keys(product).every(key => variantLinkFields.has(key))) return false;
  const urlValue = first(product, "url", graph);
  const url = text(urlValue) || text(graph.resolve(urlValue)?.["@id"]);
  if (!url || !URL.canParse(url)) return false;
  const variant = new URL(url);
  if (variant.origin !== page.origin || variant.pathname.replace(/\/$/, "") === page.pathname.replace(/\/$/, "")) return false;
  return groups.size > 0;
}

function variantIdentifiers(product: Node, graph: Graph, gtins: ReadonlySet<string>) {
  const identifiers = new Set(gtins);
  for (const field of ["sku", "productID", "mpn", "identifier"]) {
    for (const entry of graph.values(product[field])) {
      const property = graph.resolve(entry);
      const value = text(entry) || (property && hasType(property, "PropertyValue") && text(first(property, "value", graph)));
      if (value) identifiers.add(field + ":" + value);
      else if (field === "identifier" && property && !hasType(property, "PropertyValue")) {
        const id = text(property["@id"]);
        if (URL.canParse(id)) identifiers.add(field + ":" + id);
      }
    }
  }
  return identifiers;
}

function localProducts(graph: Graph, page: URL) {
  const products = new Map<Node, Set<Node>>();
  const groupsByCode = new Map<string, Node[]>();
  for (const group of graph.groups) {
    for (const code of groupCodes(group.productGroupID, graph)) {
      const matches = groupsByCode.get(code) ?? [];
      matches.push(group);
      groupsByCode.set(code, matches);
    }
  }
  for (const [product, nestedGroups] of graph.products) {
    const groups = new Set(nestedGroups);
    for (const value of graph.values(product.isVariantOf)) {
      const group = graph.resolve(value);
      if (group && hasType(group, "ProductGroup")) groups.add(group);
    }
    for (const code of groupCodes(product.inProductGroupWithID, graph)) {
      for (const group of groupsByCode.get(code) ?? []) groups.add(group);
    }
    if (!linksToOtherVariant(product, graph, page, groups)) products.set(product, groups);
  }
  return { products, groupsByCode };
}

function variantIssues(products: Map<Node, Set<Node>>, graph: Graph, gtins: ReadonlyMap<Node, ReturnType<typeof productGtins>>) {
  const issuesByProduct = new Map<Node, string[]>();
  const memberships = new Map<string | Node, Map<Node, Set<string>>>();
  const codesByParent = new Map<Node, Set<string>>();
  for (const [product, parents] of products) {
    const codes = groupCodes(product.inProductGroupWithID, graph);
    for (const parent of parents) {
      const known = codesByParent.get(parent) ?? new Set<string>();
      for (const code of codes) known.add(code);
      codesByParent.set(parent, known);
    }
  }
  for (const [product, parents] of products) {
    const ownCodes = groupCodes(product.inProductGroupWithID, graph);
    const groupCode = ownCodes[0];
    const hasParentReference = graph.values(product.isVariantOf).length > 0;
    if (!parents.size && !groupCode && !hasParentReference && !Object.hasOwn(product, "inProductGroupWithID")) continue;
    const parentCodes = [...parents].flatMap(parent => groupCodes(parent.productGroupID, graph));
    const issues: string[] = [];
    if (hasParentReference && !parents.size) issues.push("isVariantOf must reference a ProductGroup defined on this page");
    else if (!groupCode && !parentCodes.length) issues.push("missing productGroupID or inProductGroupWithID");
    if (ownCodes.length > 1) issues.push("conflicting inProductGroupWithID values");
    else if (groupCode && parentCodes.some(code => code !== groupCode)) issues.push("inProductGroupWithID does not match productGroupID");
    if ([...parents].some(parent => !groupCodes(parent.productGroupID, graph).length && (codesByParent.get(parent)?.size ?? 0) > 1)) {
      issues.push("variants of this ProductGroup have conflicting inProductGroupWithID values");
    }
    const gtin = gtins.get(product)!;
    const identifiers = variantIdentifiers(product, graph, gtin.identifiers);
    if (!identifiers.size) issues.push("missing a variant product identifier", ...gtin.issues);
    const groups = parentCodes.length ? parentCodes : groupCode ? [groupCode] : [...parents];
    for (const group of new Set<string | Node>(groups)) {
      const members = memberships.get(group) ?? new Map<Node, Set<string>>();
      members.set(product, identifiers);
      memberships.set(group, members);
    }
    issuesByProduct.set(product, issues);
  }
  for (const members of memberships.values()) {
    const counts = new Map<string, number>();
    for (const identifiers of members.values()) {
      for (const id of identifiers) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const [product, identifiers] of members) {
      if (identifiers.size && [...identifiers].every(id => (counts.get(id) ?? 0) > 1)) {
        const issues = issuesByProduct.get(product)!;
        const duplicate = "variant product identifiers are shared by other products in this group";
        if (!issues.includes(duplicate)) issues.push(duplicate);
      }
    }
  }
  return issuesByProduct;
}

const paths = ["offers", "review", "aggregateRating"] as const;

function inspectAlternative(key: typeof paths[number], value: unknown, graph: Graph) {
  const node = graph.resolve(value);
  const result = !node ? { issues: ["expected an object"], recommendations: [] }
    : key === "review" ? inspectReview(node, graph)
    : { issues: key === "offers" ? offerIssues(node, graph) : aggregateRatingIssues(node, graph), recommendations: [] };
  const describe = (issue: string) => key + ": " + issue;
  return { key, node, issues: result.issues.map(describe), recommendations: result.recommendations.map(describe) };
}

export function inspectProductSnippets(
  data: ReturnType<typeof productJsonLd>,
  pageUrl: string,
  checkEligibility: boolean,
  add: (rule: AuditRule, evidence: string) => void,
) {
  const page = new URL(pageUrl);
  for (const graph of data.graphs) inspectProductGraph(graph, page, checkEligibility, add);
}

function inspectProductGraph(
  graph: Graph,
  page: URL,
  checkEligibility: boolean,
  add: (rule: AuditRule, evidence: string) => void,
) {
  const { products, groupsByCode } = localProducts(graph, page);
  const gtins = new Map([...products.keys()].map(product => [product, productGtins(product, graph)]));
  const variants = variantIssues(products, graph, gtins);
  const today = new Date().toISOString().slice(0, 10);
  const populatedGroups = new Set([...products.values()].flatMap(groups => [...groups]));
  for (const group of graph.groups) {
    const name = nameOf(group, graph);
    const codes = groupCodes(group.productGroupID, graph);
    const issues = [
      ...(!name ? ["missing name"] : []),
      ...(!populatedGroups.has(group) ? ["ProductGroup must have a Product variant defined on this page"] : []),
      ...(codes.length > 1 ? ["conflicting productGroupID values"] : []),
      ...(codes.some(code => (groupsByCode.get(code)?.length ?? 0) > 1) ? ["productGroupID is shared by another ProductGroup on this page"] : []),
    ];
    if (issues.length) add(productSnippetEligibilityRule, (name || "ProductGroup") + ": " + issues.join("; "));
  }
  for (const product of products.keys()) {
    const name = nameOf(product, graph);
    const merchantIssues = merchantListingIssues(product, graph, page.href);
    if (merchantIssues.length) add(merchantListingRule, (name || "Product") + ": " + merchantIssues.join("; "));
    const variantFindings = variants.get(product) ?? [];
    const issues = [...(name ? [] : ["missing name"]), ...variantFindings];
    const alternatives = paths.flatMap(key => graph.values(product[key]).map(value => inspectAlternative(key, value, graph)));
    const valid = alternatives.filter(alternative => !alternative.issues.length);
    const missingAlternatives = alternatives.length === 0;
    if (missingAlternatives) issues.push("missing offers, review or aggregateRating");
    else if (!valid.length) issues.push(...new Set(alternatives.flatMap(alternative => alternative.issues)));
    if (issues.length) {
      const rule = !checkEligibility && missingAlternatives && name && !variantFindings.length
        ? productSnippetExemptionRule : productSnippetEligibilityRule;
      add(rule, (name || "Product") + ": " + issues.join("; "));
      continue;
    }
    const recommendations = [...gtins.get(product)!.issues, ...alternatives.flatMap(alternative => alternative.issues)];
    for (const { key, node, recommendations: optional } of valid) {
      recommendations.push(...optional);
      if (key === "offers" && node) recommendations.push(...offerRecommendations(node, graph, today).map(issue => "offers: " + issue));
    }
    if (alternatives.every(alternative => alternative.key === "offers")) recommendations.push("add a review or aggregateRating when available");
    if (recommendations.length) add(productSnippetRecommendationsRule, name + ": " + [...new Set(recommendations)].join("; "));
  }
}
