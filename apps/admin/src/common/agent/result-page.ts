export function takeAgentResultPage<Item>(items: readonly Item[], offset: number, limit: number, maxLength: number) {
  const page: Item[] = [];
  let length = 2;
  for (const item of items.slice(offset, offset + limit)) {
    const itemLength = JSON.stringify(item).length + 1;
    if (page.length && length + itemLength > maxLength) break;
    page.push(item);
    length += itemLength;
  }
  const end = offset + page.length;
  return { items: page, nextOffset: end < items.length ? end : null };
}
