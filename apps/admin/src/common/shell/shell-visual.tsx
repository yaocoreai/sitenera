import { Avatar, AvatarFallback, AvatarImage } from "@admin/common/ui/avatar";
import { Badge } from "@admin/common/ui/badge";
import type { AdminShellVisual } from "./shell";

export function ShellVisual({ visual, iconClassName = "size-4" }: { visual: AdminShellVisual; iconClassName?: string }) {
  if (visual.type === "avatar")
    return (
      <Avatar className="size-8 rounded-full">
        {visual.src ? <AvatarImage src={visual.src} alt="" /> : null}
        <AvatarFallback className="rounded-full bg-primary/10 text-sm font-medium text-primary">
          {visual.fallback}
        </AvatarFallback>
      </Avatar>
    );
  if (visual.type === "image")
    return (
      <img
        className="size-8 rounded-lg object-cover"
        src={visual.src}
        alt={visual.alt}
      />
    );
  const Icon = visual.icon;
  return (
    <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
      <Icon className={iconClassName} />
    </div>
  );
}

export function ShellIdentityVisual({ visual, mark }: { visual: AdminShellVisual; mark?: string }) {
  return (
    <span className="relative shrink-0">
      <ShellVisual visual={visual} iconClassName="size-4/5 shrink-0" />
      {mark && (
        <Badge
          variant="destructive"
          className="absolute bottom-0 right-0 h-3 min-h-0 rounded-sm rounded-tr-none rounded-bl-none bg-destructive px-0.5 py-0 text-[8px] leading-none text-white dark:bg-destructive"
        >
          <span>{mark}</span>
        </Badge>
      )}
    </span>
  );
}
