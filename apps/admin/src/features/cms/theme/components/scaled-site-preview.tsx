import { useEffect, useRef, useState } from "react";

import { cn } from "@admin/common/utils/style";

const DESIGN_WIDTH = 1440;

const previewPlaceholder = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 500">
    <rect width="1200" height="500" fill="#e7e5e4"/>
    <rect width="1200" height="48" fill="#d6d3d1"/>
    <rect x="36" y="16" width="88" height="16" rx="4" fill="#a8a29e"/>
    <rect x="760" y="18" width="56" height="12" rx="4" fill="#a8a29e"/>
    <rect x="832" y="18" width="56" height="12" rx="4" fill="#a8a29e"/>
    <rect x="904" y="18" width="56" height="12" rx="4" fill="#a8a29e"/>
    <rect x="360" y="150" width="480" height="28" rx="6" fill="#a8a29e"/>
    <rect x="430" y="196" width="340" height="14" rx="4" fill="#d6d3d1"/>
    <rect x="72" y="280" width="320" height="160" rx="12" fill="#d6d3d1"/>
    <rect x="440" y="280" width="320" height="160" rx="12" fill="#d6d3d1"/>
    <rect x="808" y="280" width="320" height="160" rx="12" fill="#d6d3d1"/>
  </svg>`,
)}`;

export function ScaledSitePreview({
  src,
  title,
  loading = "lazy",
  className,
}: {
  src?: string;
  title: string;
  loading?: "eager" | "lazy";
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [readySrc, setReadySrc] = useState<string>();
  const ready = Boolean(src) && readySrc === src;
  const scale = size.width > 0 ? size.width / DESIGN_WIDTH : 0;
  const frameHeight = scale > 0 ? size.height / scale : 0;

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const width = rect.width;
      const height = rect.height;
      setSize((current) =>
        Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1
          ? current
          : { width, height },
      );
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      aria-busy={Boolean(src) && !ready}
      className={cn("relative overflow-hidden bg-muted", className)}
      ref={rootRef}
    >
      <img
        alt=""
        className={cn("absolute inset-0 size-full object-cover", ready && "invisible")}
        draggable={false}
        src={previewPlaceholder}
      />
      {src && scale > 0 && frameHeight > 0 ? (
        <iframe
          aria-hidden={!ready}
          className={cn(
            "pointer-events-none absolute top-0 left-0 border-0 bg-background",
            ready ? "visible opacity-100" : "invisible opacity-0",
          )}
          key={src}
          loading={loading}
          onLoad={() => setReadySrc(src)}
          scrolling="no"
          src={src}
          style={{
            width: `${DESIGN_WIDTH}px`,
            height: `${frameHeight}px`,
            transform: `scale3d(${scale}, ${scale}, 1)`,
            transformOrigin: "0 0",
          }}
          tabIndex={-1}
          title={title}
        />
      ) : null}
    </div>
  );
}
