const indexNowKeyPath = /^\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\.txt$/;
const headerBreak = /[\u0000-\u001f\u007f]/;

export type SiteFileSelectorRow = Readonly<{
  id: string;
  path: string;
  domainId: string | null;
  contentType: string | null;
  contentKind: string | null;
  updatedAt: string;
  text: string;
}>;

export function parseSiteFileSelectorRows(value: unknown): SiteFileSelectorRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id || typeof row.path !== "string" || !row.path) return [];
    const content = row.content;
    const record = content && typeof content === "object" ? content as Record<string, unknown> : undefined;
    const contentKind = typeof record?.type === "string"
      ? record.type
      : typeof record?.reference === "string"
        ? "asset"
        : null;
    return [{
      id: row.id,
      path: row.path,
      domainId: typeof row.domainId === "string" && row.domainId ? row.domainId : null,
      contentType: typeof row.contentType === "string" && row.contentType ? row.contentType : null,
      contentKind,
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
      text: typeof record?.text === "string" ? record.text : "",
    }];
  });
}

export function siteFileIsServed(
  file: SiteFileSelectorRow,
  options: Readonly<{ domainId?: string; indexNowKey?: boolean }>,
) {
  return selectSiteFiles([file], options).some((item) => item.id === file.id);
}

export function selectSiteFiles(
  files: readonly SiteFileSelectorRow[],
  options: Readonly<{ domainId?: string; indexNowKey?: boolean }>,
) {
  const scoped = options.domainId !== undefined || options.indexNowKey
    ? servedOnDomain(files, options.domainId)
    : [...files];
  const chosen = options.indexNowKey ? scoped.filter(isIndexNowKeyFile) : scoped;
  return chosen.sort((left, right) => left.path.localeCompare(right.path) || left.id.localeCompare(right.id));
}

function servedOnDomain(files: readonly SiteFileSelectorRow[], domainId: string | undefined) {
  const visible = files.filter((file) => file.domainId === null || (domainId !== undefined && file.domainId === domainId));
  const winners = new Map<string, SiteFileSelectorRow>();
  for (const file of visible) {
    const current = winners.get(file.path);
    winners.set(file.path, current ? preferredSiteFile(current, file) : file);
  }
  return [...winners.values()];
}

function preferredSiteFile(left: SiteFileSelectorRow, right: SiteFileSelectorRow) {
  const leftScope = left.domainId === null ? 1 : 0;
  const rightScope = right.domainId === null ? 1 : 0;
  if (leftScope !== rightScope) return leftScope < rightScope ? left : right;
  return left.updatedAt >= right.updatedAt ? left : right;
}

function isIndexNowKeyFile(file: SiteFileSelectorRow) {
  const key = indexNowKeyPath.exec(file.path)?.[1];
  return Boolean(
    file.contentKind === "text"
    && file.contentType
    && !headerBreak.test(file.contentType)
    && key
    && key === file.text.trim()
    && key.length >= 8
    && key.length <= 128,
  );
}
