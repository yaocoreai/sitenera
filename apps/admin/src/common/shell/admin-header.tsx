import * as React from "react";
import Link from "@admin/common/navigation";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@admin/common/ui/breadcrumb";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { SidebarTrigger } from "@admin/common/ui/sidebar";
import { AdminFontSize } from "./admin-font-size";
import { Locale } from "./admin-locale";
import { AdminThemeToggle } from "./admin-theme-toggle";
import type { BreadcrumbSegment } from "./breadcrumbs";
import type { AdminShellHeaderTool, AdminShellMenuItem } from "./shell";

type Props = {
  model: Readonly<{
    breadcrumbs: readonly BreadcrumbSegment[];
    tools: readonly AdminShellHeaderTool[];
  }>;
};

function MenuItem({ item }: { item: AdminShellMenuItem }) {
  const Icon = item.icon;
  if (item.type === "link")
    return (
      <DropdownMenuItem asChild>
        <Link href={item.href}>
          {Icon ? <Icon className="mr-2 size-4" /> : null}
          {item.label}
        </Link>
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuItem
      className={
        item.variant === "destructive"
          ? "text-destructive focus:text-destructive"
          : undefined
      }
      onClick={() => void item.onSelect()}
    >
      {Icon ? <Icon className="mr-2 size-4" /> : null}
      {item.label}
    </DropdownMenuItem>
  );
}

function Tool({ tool }: { tool: AdminShellHeaderTool }) {
  if (tool.type === "locale") return <Locale />;
  if (tool.type === "theme-toggle") return <AdminThemeToggle />;
  if (tool.type === "font-size") return <AdminFontSize />;
  if (tool.type === "widget") {
    const Component = tool.component;
    return <Component />;
  }
  const Icon = tool.icon;
  const content = (
    <>
      <Icon className="size-4" />
      {tool.badge !== undefined ? (
        <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground">
          {tool.badge}
        </span>
      ) : null}
      <span className="sr-only">{tool.label}</span>
    </>
  );
  if (tool.type === "link")
    return (
      <Button variant="outline" size="icon-sm" asChild>
        <Link href={tool.href} className="relative">
          {content}
        </Link>
      </Button>
    );
  if (tool.type === "action")
    return (
      <Button
        variant="outline"
        size="icon-sm"
        className="relative"
        aria-label={tool.label}
        onClick={() => void tool.onSelect()}
      >
        {content}
      </Button>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon-sm"
          className="relative"
          aria-label={tool.label}
        >
          {content}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {tool.items.map((item) => (
          <MenuItem key={item.key} item={item} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AdminHeader({ model }: Props) {
  return (
    <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-4 border-b border-border bg-background px-3 sm:px-4 lg:px-6">
      <div className="flex flex-1 items-center gap-4">
        <SidebarTrigger
          variant="outline"
          size="icon-sm"
          className="size-8 [&_svg]:size-4"
        />
        <Breadcrumb className="hidden sm:block">
          <BreadcrumbList>
            {model.breadcrumbs.map((item, index) => {
              const isLast = index === model.breadcrumbs.length - 1;
              return (
                <React.Fragment key={`${item.label}-${index}`}>
                  <BreadcrumbItem>
                    {isLast ? (
                      <BreadcrumbPage>{item.label}</BreadcrumbPage>
                    ) : item.href ? (
                      <BreadcrumbLink asChild>
                        <Link href={item.href}>{item.label}</Link>
                      </BreadcrumbLink>
                    ) : (
                      <span className="text-muted-foreground">
                        {item.label}
                      </span>
                    )}
                  </BreadcrumbItem>
                  {!isLast ? <BreadcrumbSeparator /> : null}
                </React.Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {model.tools.map((tool) => (
          <Tool key={tool.key} tool={tool} />
        ))}
      </div>
    </header>
  );
}
