import React from "react";

import { t } from "@admin/common/i18n";
import { cn } from "@admin/common/utils/style";

interface PageHeaderProps {
  title: string;
  description?: string;
  children?: React.ReactNode;
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  divider?: boolean;
}

const headingByLevel = {
  1: "h1",
  2: "h2",
  3: "h3",
  4: "h4",
  5: "h5",
  6: "h6",
} as const;

export function PageHeader({
  title,
  description,
  children,
  level = 1,
  divider = false,
}: PageHeaderProps) {
  const Heading = headingByLevel[level];

  return (
    <div
      className={cn(
        "flex flex-col items-start gap-3 sm:flex-row sm:flex-wrap sm:justify-between sm:gap-4",
        divider && "border-b pb-4",
      )}
    >
      <div className="min-w-0 space-y-1">
        <Heading className="text-2xl font-bold tracking-tight">{t(title)}</Heading>
        {description && <p className="text-muted-foreground">{t(description)}</p>}
      </div>
      {children && (
        <div className="flex w-full min-w-0 max-w-full flex-wrap items-center justify-start gap-2 sm:w-auto sm:shrink-0">
          {children}
        </div>
      )}
    </div>
  );
}
