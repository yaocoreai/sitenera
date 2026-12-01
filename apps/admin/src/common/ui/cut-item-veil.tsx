import { cn } from "@admin/common/utils/style";

export function CutItemVeil({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-0 z-[1] bg-background/25 backdrop-blur-[1px]",
        className,
      )}
    />
  );
}
