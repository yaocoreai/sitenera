import { t, useExactUiText } from "@admin/common/i18n";
import Link from "@admin/common/navigation";
import { ChevronRight, ChevronsUpDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@admin/common/ui/collapsible";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@admin/common/ui/sidebar";
import type { AdminSidebarMenuItem } from "./navigation";
import { resolveShellIdentity, type AdminShellMenuItem, type AdminShellViewModel } from "./shell";
import { ShellIdentityVisual, ShellVisual } from "./shell-visual";

function shownMenuLabel(exactText: (value: string) => string, item: AdminSidebarMenuItem) {
  return item.literalLabel ? item.label : exactText(item.label);
}

function AccountMenuItem({
  item,
  onNavigate,
}: {
  item: AdminShellMenuItem;
  onNavigate: () => void;
}) {
  const Icon = item.icon;
  if (item.type === "link")
    return (
      <DropdownMenuItem asChild>
        <Link href={item.href} className="cursor-pointer" onClick={onNavigate}>
          {Icon ? <Icon className="mr-2 size-4 text-muted-foreground" /> : null}
          <span>{item.label}</span>
        </Link>
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuItem
      className={
        item.variant === "destructive"
          ? "cursor-pointer text-destructive focus:text-destructive"
          : "cursor-pointer"
      }
      onClick={() => void item.onSelect()}
    >
      {Icon ? <Icon className="mr-2 size-4 text-muted-foreground" /> : null}
      <span>{item.label}</span>
    </DropdownMenuItem>
  );
}

export function AdminSidebar({ model }: { model: AdminShellViewModel }) {
  const exactText = useExactUiText();
  const { setOpenMobile, isMobile, state } = useSidebar();
  const switcher = model.identitySwitcher;
  const identity = resolveShellIdentity(model);
  const handleNavigate = () => {
    if (isMobile) setOpenMobile(false);
  };
  const identityBody = (
    <>
      <ShellIdentityVisual visual={identity.visual} mark={model.mark} />
      <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
        <span className="truncate font-semibold">{identity.title}</span>
        {identity.description ? (
          <span className="truncate text-xs text-muted-foreground">
            {t(identity.description)}
          </span>
        ) : null}
      </div>
      {switcher ? (
        <SidebarMenuAction
          aria-label={t(switcher.label)}
          className="top-1/2 -translate-y-1/2 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
        >
          <ChevronsUpDown className="size-4" />
        </SidebarMenuAction>
      ) : null}
    </>
  );
  const identityContent = (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          size="lg"
          asChild
          className="pr-10 group-data-[collapsible=icon]:h-12! group-data-[collapsible=icon]:w-8! group-data-[collapsible=icon]:pr-0"
        >
          {!switcher && identity.href ? (
            <Link href={identity.href} onClick={handleNavigate}>
              {identityBody}
            </Link>
          ) : (
            <div>{identityBody}</div>
          )}
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );

  return (
    <Sidebar collapsible="icon" variant="inset">
      {switcher ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarHeader>{identityContent}</SidebarHeader>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-64 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="start"
            sideOffset={8}
          >
            <DropdownMenuLabel>{t(switcher.label)}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuRadioGroup
                value={switcher.selectedId}
                onValueChange={switcher.onSelect}
              >
                {switcher.options.map((option) => (
                  <DropdownMenuRadioItem
                    key={option.id}
                    value={option.id}
                    className="items-start py-2 [&>span.absolute]:top-[11px]"
                  >
                    <div className="grid gap-0.5">
                      <span className="font-medium">{option.title}</span>
                      {option.description ? (
                        <span className="text-xs text-muted-foreground">
                          {option.description}
                        </span>
                      ) : null}
                    </div>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            {!switcher.options.length ? (
              <DropdownMenuItem disabled>
                {t(switcher.emptyMessage)}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <SidebarHeader>{identityContent}</SidebarHeader>
      )}

      <SidebarContent>
        {model.menus.map((section) => (
          <SidebarGroup key={section.key}>
            <SidebarGroupLabel>{section.label}</SidebarGroupLabel>
            <SidebarMenu>
              {section.children.map((item) => {
                if (item.type === "menu") {
                  const Icon = item.icon;
                  return (
                    <SidebarMenuItem key={item.key}>
                      <SidebarMenuButton
                        asChild
                        isActive={model.activeMenuKey === item.key}
                        tooltip={shownMenuLabel(exactText, item)}
                        onClick={handleNavigate}
                      >
                        <Link href={item.href}>
                          {Icon ? <Icon /> : null}
                          <span>{shownMenuLabel(exactText, item)}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                }

                const Icon = item.icon;
                const isActive = item.children.some(
                  (child) => child.key === model.activeMenuKey,
                );
                if (state === "collapsed" && !isMobile)
                  return (
                    <SidebarMenuItem key={item.key}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <SidebarMenuButton
                            tooltip={exactText(item.label)}
                            isActive={isActive}
                          >
                            {Icon ? <Icon /> : null}
                            <span>{exactText(item.label)}</span>
                          </SidebarMenuButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          side="right"
                          align="start"
                          sideOffset={16}
                        >
                          <DropdownMenuLabel>{exactText(item.label)}</DropdownMenuLabel>
                          {item.children.map((child) => (
                            <DropdownMenuItem
                              asChild
                              key={child.key}
                              className={
                                model.activeMenuKey === child.key
                                  ? "bg-accent text-accent-foreground"
                                  : ""
                              }
                            >
                              <Link href={child.href} onClick={handleNavigate}>
                                {shownMenuLabel(exactText, child)}
                              </Link>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </SidebarMenuItem>
                  );

                return (
                  <Collapsible
                    key={item.key}
                    asChild
                    defaultOpen={isActive}
                    className="group/collapsible"
                  >
                    <SidebarMenuItem>
                      <CollapsibleTrigger asChild>
                        <SidebarMenuButton
                          tooltip={exactText(item.label)}
                          isActive={isActive}
                        >
                          {Icon ? <Icon /> : null}
                          <span>{exactText(item.label)}</span>
                          <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
                        </SidebarMenuButton>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <SidebarMenuSub className="py-2">
                          {item.children.map((child) => (
                            <SidebarMenuSubItem key={child.key}>
                              <SidebarMenuSubButton
                                asChild
                                isActive={model.activeMenuKey === child.key}
                                onClick={handleNavigate}
                              >
                                <Link href={child.href}>
                                  <span>{shownMenuLabel(exactText, child)}</span>
                                </Link>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          ))}
                        </SidebarMenuSub>
                      </CollapsibleContent>
                    </SidebarMenuItem>
                  </Collapsible>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      {model.account ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarFooter>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    size="lg"
                    className="h-auto data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                  >
                    <ShellVisual visual={model.account.identity.visual} />
                    <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                      <span className="truncate font-semibold">
                        {model.account.identity.title}
                      </span>
                      {model.account.identity.description ? (
                        <span className="truncate text-xs">
                          {t(model.account.identity.description)}
                        </span>
                      ) : null}
                    </div>
                    <ChevronsUpDown className="ml-auto size-4 shrink-0" />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? "top" : "right"}
            align="end"
            sideOffset={8}
          >
            <DropdownMenuLabel className="font-normal">
              <div className="flex items-center gap-2">
                <ShellVisual visual={model.account.identity.visual} />
                <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">
                    {model.account.identity.title}
                  </span>
                  {model.account.identity.description ? (
                    <span className="truncate text-xs">
                      {t(model.account.identity.description)}
                    </span>
                  ) : null}
                </div>
              </div>
            </DropdownMenuLabel>
            {model.account.groups.map((group) => (
              <div key={group.key}>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  {group.items.map((item) => (
                    <AccountMenuItem
                      key={item.key}
                      item={item}
                      onNavigate={handleNavigate}
                    />
                  ))}
                </DropdownMenuGroup>
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </Sidebar>
  );
}
