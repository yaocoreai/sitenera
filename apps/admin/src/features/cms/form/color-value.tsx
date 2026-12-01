import { colorValueBackground, parseColorValue } from "@admin/common/color";
import { cn } from "@admin/common/utils/style";

export function cmsColorPreviewBackground(value: string): string | undefined {
  const parsed = parseColorValue(value);
  return parsed ? colorValueBackground(parsed) : undefined;
}

export function readCmsColorCss(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const css = value.trim();
  return css || undefined;
}

/** Read-only color chrome for lists and summaries: swatch + CSS string. */
export function CmsColorValue({
  value,
  className,
  empty = "—",
}: {
  value: unknown;
  className?: string;
  empty?: string;
}) {
  const css = readCmsColorCss(value);
  if (!css) {
    return <span className="text-muted-foreground">{empty}</span>;
  }
  return (
    <span
      className={cn("flex min-w-0 items-center gap-2", className)}
      title={css}
    >
      <span
        className="h-4 w-4 shrink-0 rounded-sm border border-border"
        style={{ background: cmsColorPreviewBackground(css) }}
        aria-hidden
      />
      <span className="min-w-0 truncate font-mono text-sm">{css}</span>
    </span>
  );
}
