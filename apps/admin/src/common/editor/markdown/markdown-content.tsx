import { useEffect, useId, useMemo, useRef, type MouseEvent } from "react";

import { cn } from "@admin/common/utils/style";
import type { MarkdownAsset } from "./assets";
import { renderMarkdownDiagrams } from "./diagrams";
import { markdownHtml } from "./html";
import "./style.css";

type Props = {
  value: string;
  baseUrl?: string;
  assets?: ReadonlyMap<string, MarkdownAsset>;
  className?: string;
  diagrams?: boolean;
};

export function MarkdownContent({ value, baseUrl, assets, className, diagrams = false }: Props) {
  const instanceId = useId();
  const idPrefix = `markdown-${instanceId.replace(/[^A-Za-z0-9_-]/g, "")}-`;
  const root = useRef<HTMLDivElement>(null);
  const markup = useMemo(() => ({ __html: markdownHtml(value, { baseUrl, idPrefix, assets }) }), [value, baseUrl, idPrefix, assets]);

  useEffect(() => {
    if (!diagrams || !root.current) return;
    const controller = new AbortController();
    void renderMarkdownDiagrams(root.current, controller.signal);
    return () => controller.abort();
  }, [diagrams, markup]);

  function openLink(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    const href = link?.getAttribute("href");
    if (!(link instanceof HTMLAnchorElement) || !href || href.startsWith("#")) return;
    event.preventDefault();
    window.open(link.href, "_blank", "noopener,noreferrer");
  }

  return <div key={markup.__html} ref={root} className={cn("markdown-content", className)}
    onClick={openLink} dangerouslySetInnerHTML={markup} />;
}
