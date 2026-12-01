import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

/** Copy the rendered summary line into the tooltip. */
export function syncSummaryTextTitle(node: HTMLElement) {
  const text = node.textContent?.replace(/\s+/g, " ").trim() ?? "";
  if (text) node.title = text;
}

/** Descriptions are often React nodes, and resolved names arrive after the first paint. */
export function showSummaryTextTitle(event: { currentTarget: HTMLElement }) {
  syncSummaryTextTitle(event.currentTarget);
}

export function SummaryLine({ className, children, ...props }: ComponentProps<"div">) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const sync = () => syncSummaryTextTitle(node);
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(node, { subtree: true, characterData: true, childList: true });
    return () => observer.disconnect();
  }, []);
  return (
    <div
      {...props}
      ref={ref}
      className={className}
      onMouseEnter={showSummaryTextTitle}
      onFocus={showSummaryTextTitle}
    >
      {children}
    </div>
  );
}

import type { FormObjectSummaryImage } from "@admin/common/form/types";
import { cn } from "@admin/common/utils/style";

export function ObjectSummaryMedia({
  image,
  icon,
  media,
  fallbackAlt,
  className,
}: {
  image?: FormObjectSummaryImage;
  icon?: ReactNode;
  media?: ReactNode;
  fallbackAlt: string;
  className?: string;
}) {
  const frameClassName = cn(
    "size-8 shrink-0 overflow-hidden rounded-md bg-muted",
    className,
  );
  const source = !image ? undefined : typeof image === "string" ? image : image.src;
  const [failedSrc, setFailedSrc] = useState<string>();
  const visibleSource = source && failedSrc !== source ? source : undefined;

  if (media) return <div className={cn(frameClassName, "empty:hidden")}>{media}</div>;

  if (visibleSource) {
    const alt =
      !image || typeof image === "string" ? fallbackAlt : (image.alt ?? fallbackAlt);

    return (
      <div className={frameClassName}>
        <img
          src={visibleSource}
          alt={alt}
          className="size-full object-cover"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(visibleSource)}
        />
      </div>
    );
  }

  if (!icon) return source ? <div className={frameClassName} /> : null;

  return (
    <div className={cn("flex items-center justify-center", frameClassName)}>
      {icon}
    </div>
  );
}
