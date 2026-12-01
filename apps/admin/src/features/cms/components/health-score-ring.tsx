import { cn } from "@admin/common/utils/style";

type Props = {
  label: string;
  score: number | null;
  progress: number | null;
  progressLabel: string;
  caption?: string;
};

export function HealthScoreRing({ label, score, progress, progressLabel, caption }: Props) {
  return (
    <section className="flex justify-center py-2 text-center">
      <div className="relative grid size-56 place-items-center sm:size-60">
        <svg className="absolute inset-0 size-full -rotate-90" viewBox="0 0 120 120" role="progressbar"
          aria-label={progressLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress == null ? undefined : Math.round(progress)}>
          <circle cx="60" cy="60" r="56" fill="none" strokeWidth="3" stroke="currentColor" className="text-muted" />
          {progress != null && progress > 0 && <circle cx="60" cy="60" r="56" pathLength="100" fill="none" strokeWidth="3"
            stroke="currentColor" strokeLinecap="round" strokeDasharray="100" strokeDashoffset={100 - progress}
            className="text-primary motion-safe:transition-[stroke-dashoffset] motion-safe:duration-500" />}
        </svg>
        <div className="grid w-2/3 justify-items-center gap-2">
          <span className="text-sm font-medium text-muted-foreground">{label}</span>
          <span className={cn("text-6xl leading-none font-semibold tracking-tight tabular-nums",
            score != null && score < 60 && "text-destructive dark:text-red-400")}>{score ?? "—"}</span>
          {caption && <span className="text-xs tabular-nums text-muted-foreground">{caption}</span>}
        </div>
      </div>
    </section>
  );
}
