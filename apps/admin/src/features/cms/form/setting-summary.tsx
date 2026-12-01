import { t, useUiText } from "@admin/common/i18n";
import type { ReactNode } from "react";
import { ImageIcon } from "lucide-react";

import type { FormObjectSummaryValue, FormObjectValue } from "@admin/common/form/types";
import {
  CmsAssetCardVisual,
  resolvedCmsAssetCardFields,
} from "../assets/components/asset-card-visual";
import type { SettingField } from "../theme/data/settings";
import { editorAssetPreviewMimeType } from "./editor-asset-preview";
import {
  cmsEntryLinkLine,
  coerceCmsEditorLinkValue,
  isCmsLinkStored,
  isCmsModuleRef,
  cmsStoredLinkRole,
  moduleKeyFromReference,
} from "./editor-document";
import {
  useResolvedCmsAssets,
  useResolvedCmsLinks,
  useResolvedCmsModuleEntries,
} from "./resource-context";
import {
  matchCmsSettingSummary,
  summaryModuleImageRefs,
  summarySourceSelector,
  type CmsSettingSummaryDetail,
} from "./setting-summary-match";

function SettingCopy({ text }: { text: string }) {
  const uiText = useUiText();
  return <>{uiText(text)}</>;
}

export function CountedSettingTitle({ label, count }: { label: string; count: number }) {
  const uiText = useUiText();
  return <>{t("{item} {count}", { item: uiText(label), count })}</>;
}

function CmsSettingSummaryImage({ id, alt }: { id: string; alt: string }) {
  const query = useResolvedCmsAssets([id]);
  const asset = query.data?.[0];
  if (!asset) {
    return (
      <div className="flex size-full items-center justify-center">
        <ImageIcon className="size-4 text-muted-foreground" aria-label={alt} />
      </div>
    );
  }
  const mime = editorAssetPreviewMimeType(asset);
  return (
    <CmsAssetCardVisual
      {...resolvedCmsAssetCardFields({ ...asset, name: asset.name || alt })}
      mimeType={mime ?? `${asset.type}/`}
      sizes="32px"
      iconClassName="size-4 text-muted-foreground"
      className="size-full"
    />
  );
}

function CmsSettingSummaryAssetTitle({ id, fallback, extra = 0 }: { id: string; fallback: string; extra?: number }) {
  const query = useResolvedCmsAssets([id]);
  const name = query.data?.[0]?.name?.trim();
  const suffix = extra > 0 ? ` (+${extra})` : "";
  if (!name) return <><SettingCopy text={fallback} />{suffix}</>;
  return <>{`${name}${suffix}`}</>;
}

function readSummaryLinks(value: unknown) {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  return items.flatMap((item) => {
    const link = coerceCmsEditorLinkValue(item);
    return link ? [link] : [];
  });
}

function CmsSettingSummaryLink({ value }: { value: unknown }) {
  const stored = readSummaryLinks(value);
  const link = stored[0];
  const referenceLink = isCmsLinkStored(link) ? link : undefined;
  const assetLink = Boolean(referenceLink && cmsStoredLinkRole(referenceLink.reference) === "asset");
  const moduleKey = referenceLink && !assetLink ? moduleKeyFromReference(referenceLink.reference) : undefined;
  const links = useResolvedCmsLinks(assetLink && referenceLink ? [referenceLink.id] : []);
  const entries = useResolvedCmsModuleEntries(
    referenceLink && moduleKey ? [{ reference: moduleKey, id: referenceLink.id }] : [],
  );
  if (!link) return null;
  if (!referenceLink && "href" in link) return <>{link.href}</>;
  if (!referenceLink) return null;
  const fallback = assetLink ? referenceLink.id : `${moduleKey ?? referenceLink.reference} · ${referenceLink.id}`;
  const line = cmsEntryLinkLine(referenceLink, links.data, entries.data) || fallback;
  const extra = stored.length > 1 ? ` (+${stored.length - 1})` : "";
  return <>{`${line}${extra}`}</>;
}

function CmsSettingSummaryModules({ value }: { value: unknown }) {
  const refs = readModuleRefs(value);
  const entries = useResolvedCmsModuleEntries(refs);
  const first = refs[0];
  if (!first) return null;
  const resolved = entries.data.get(`${first.reference}:${first.id}`);
  const line = resolved?.label?.trim() || `${first.reference} · ${first.id}`;
  const extra = refs.length > 1 ? ` (+${refs.length - 1})` : "";
  return <>{`${line}${extra}`}</>;
}

function readModuleRefs(value: unknown) {
  return listed(value).flatMap((item) => {
    if (!isCmsModuleRef(item)) return [];
    const moduleKey = moduleKeyFromReference(item.reference);
    return moduleKey ? [{ reference: moduleKey, id: item.id }] : [];
  });
}


function listed(value: unknown) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function CmsSettingSummaryEntryImage({
  fields,
  value,
  alt,
}: {
  fields: readonly SettingField[];
  value: FormObjectValue;
  alt: string;
}) {
  const refs = summaryModuleImageRefs(fields, value);
  const entries = useResolvedCmsModuleEntries(refs);
  const assetId = refs
    .map((ref) => entries.data.get(`${ref.reference}:${ref.id}`)?.image?.assetId)
    .find((id): id is string => Boolean(id));
  if (!assetId) return null;
  return <CmsSettingSummaryImage id={assetId} alt={alt} />;
}

const summaryDetailViews = {
  text: (detail: CmsSettingSummaryDetail) => detail.kind === "text" ? detail.text : null,
  link: (detail: CmsSettingSummaryDetail) => detail.kind === "link" ? <CmsSettingSummaryLink value={detail.value} /> : null,
  module: (detail: CmsSettingSummaryDetail) => detail.kind === "module" ? <CmsSettingSummaryModules value={detail.value} /> : null,
} satisfies Record<CmsSettingSummaryDetail["kind"], (detail: CmsSettingSummaryDetail) => ReactNode>;

function leadDetail(details: readonly CmsSettingSummaryDetail[], allowWeak: boolean) {
  const texts = details.flatMap((detail) =>
    detail.kind === "text" && detail.text.trim() && !summarySourceSelector(detail.key)
      ? [{ key: detail.key, text: detail.text.trim(), copy: detail.copy === true }]
      : [],
  );
  if (!texts.length) return undefined;
  const strong = texts.find((detail) => !detail.copy && !/^\d+(?:\.\d+)?$/.test(detail.text));
  if (strong) return strong;
  if (!allowWeak) return undefined;
  return texts.find((detail) => !/^\d+(?:\.\d+)?$/.test(detail.text)) ?? texts[0];
}

function joinSummaryParts(parts: ReadonlyArray<{ key: string; node: ReactNode }>) {
  if (!parts.length) return undefined;
  return (
    <>
      {parts.map((part, index) => (
        <span key={part.key}>
          {index > 0 ? " · " : null}
          {part.node}
        </span>
      ))}
    </>
  );
}

export function buildCmsSettingSummary(
  fields: readonly SettingField[],
  value: FormObjectValue,
  fallbackTitle: string,
  options?: { titleFromDetails?: boolean },
): FormObjectSummaryValue {
  const match = matchCmsSettingSummary(fields, value);
  const hasMediaOrReference = Boolean(match.imageId) || match.details.some((part) => part.kind === "link" || part.kind === "module");
  const hasSourceMarker = match.details.some((part) => part.kind === "text" && summarySourceSelector(part.key));
  const promoted = options?.titleFromDetails && !match.title ? leadDetail(match.details, !hasMediaOrReference && !hasSourceMarker) : undefined;
  const titleText = match.title ?? promoted?.text ?? fallbackTitle;
  const title = match.title
    ? match.title
    : promoted
      ? (promoted.copy ? <SettingCopy text={promoted.text} /> : promoted.text)
      : fallbackTitle
        ? <SettingCopy text={fallbackTitle} />
        : fallbackTitle;
  const parts: Array<{ key: string; node: ReactNode }> = [];
  if (match.moreFields > 0) parts.push({ key: "__more_fields__", node: t("{count} more fields", { count: match.moreFields }) });
  for (const part of match.details) {
    if (part.key === promoted?.key) continue;
    const value = part.kind === "text" && part.copy ? <SettingCopy text={part.text} /> : summaryDetailViews[part.kind](part);
    parts.push({
      key: part.key,
      node: <><SettingCopy text={part.label} />: {value}</>,
    });
  }
  const description = joinSummaryParts(parts);
  const media = match.imageId
    ? <CmsSettingSummaryImage id={match.imageId} alt={titleText} />
    : <CmsSettingSummaryEntryImage fields={fields} value={value} alt={titleText} />;
  const referenceKeys = new Set(match.details.flatMap((part) =>
    part.key !== promoted?.key && (part.kind === "link" || part.kind === "module") ? [part.key] : [],
  ));
  if (options?.titleFromDetails && !match.title && !promoted && referenceKeys.size) {
    const referenceTitle = joinSummaryParts(match.details.flatMap((part) => {
      if (!referenceKeys.has(part.key)) return [];
      const node = summaryDetailViews[part.kind](part);
      return node ? [{ key: part.key, node }] : [];
    }));
    if (referenceTitle) {
      const rest = joinSummaryParts(parts.filter((part) => !referenceKeys.has(part.key)));
      return { title: referenceTitle, ...(rest ? { description: rest } : {}), media };
    }
  }
  if (options?.titleFromDetails && !match.title && !promoted && match.imageId) {
    return {
      title: <CmsSettingSummaryAssetTitle id={match.imageId} fallback={fallbackTitle} extra={match.imageCount && match.imageCount > 1 ? match.imageCount - 1 : 0} />,
      ...(description ? { description } : {}),
      media,
    };
  }

  return {
    title,
    ...(description ? { description } : {}),
    media,
  };
}

export function buildCmsObjectSummary(
  fields: readonly SettingField[],
  value: FormObjectValue,
  fallbackTitle: string,
): FormObjectSummaryValue {
  return buildCmsSettingSummary(fields, value, fallbackTitle, { titleFromDetails: true });
}
