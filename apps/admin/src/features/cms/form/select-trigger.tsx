import { ChevronDown, X } from "lucide-react";

import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormMessage,
} from "@admin/common/ui/form";
import { NestedIconAction } from "@admin/common/ui/nested-icon-action";
import { cn } from "@admin/common/utils/style";
import { t, useUiLabel } from "@admin/common/i18n";


export type CmsSelectTriggerItem = Readonly<{
  key: string;
  title: string;
}>;

/**
 * Select-like outer chrome for CMS query filters (module/asset, and similar).
 * Clicking the trigger opens the field's selector; it does not embed a popover list.
 */
export function CmsSelectTrigger({
  items,
  fieldLabel,
  fieldDescription,
  required,
  multiple,
  disabled,
  placeholder,
  onOpen,
  menu,
  onRemove,
  onClear,
}: {
  items: readonly CmsSelectTriggerItem[];
  fieldLabel: string;
  fieldDescription?: string;
  required?: boolean;
  multiple: boolean;
  disabled: boolean;
  placeholder: string;
  onOpen: () => void;
  menu?: readonly Readonly<{
    label: string;
    description?: string;
    disabled?: boolean;
    onSelect?: () => void;
  }>[];
  onRemove: (index: number) => void;
  onClear: () => void;
}) {
  const uiLabel = useUiLabel();
  const summaryText =
    items.length > 0 ? items.map((item) => item.title).join(", ") : placeholder;
  const trigger = (
    <Button
      type="button"
      variant="outline"
      disabled={disabled}
      {...(menu?.length ? {} : { onClick: onOpen })}
      className={cn(
        "h-auto min-h-9 w-full justify-between px-3 py-1 font-normal hover:bg-background",
        items.length > 0 ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {multiple && items.length > 0 ? (
          items.map((item, index) => (
            <Badge
              key={item.key}
              variant="secondary"
              className="h-6 max-w-[150px] gap-1 truncate py-0 pr-1"
            >
              <span className="truncate">{item.title}</span>
              <NestedIconAction
                label={t("Remove {title}", { title: item.title })}
                disabled={disabled}
                onAction={() => onRemove(index)}
              >
                <X className="size-3 shrink-0 opacity-50 hover:opacity-100" />
              </NestedIconAction>
            </Badge>
          ))
        ) : (
          <span className="truncate text-left">{summaryText}</span>
        )}
      </div>
      <div className="ml-2 flex shrink-0 items-center">
        {items.length > 0 ? (
          <NestedIconAction
            label={t("Clear {fieldLabel}", { fieldLabel: uiLabel(fieldLabel) })}
            disabled={disabled}
            className="mr-2"
            onAction={onClear}
          >
            <X className="size-4 text-muted-foreground hover:text-foreground" />
          </NestedIconAction>
        ) : null}
        <ChevronDown className="size-4 text-muted-foreground" />
      </div>
    </Button>
  );

  return (
    <>
      <FormFieldHeader
        label={fieldLabel}
        required={required}
        description={fieldDescription}
      />
      <FormFieldBody>
        <FormControl>
          {menu?.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
                {menu.map((item) => (
                  <DropdownMenuItem
                    key={`${item.label}:${item.description ?? ""}`}
                    disabled={disabled || item.disabled || !item.onSelect}
                    onSelect={() => {
                      if (!item.onSelect) return;
                      window.setTimeout(item.onSelect, 0);
                    }}
                  >
                    <span className="min-w-0 truncate">
                      {uiLabel(item.label)}
                      {item.description ? (
                        <span className="ml-1 text-muted-foreground">
                          ({item.description})
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            trigger
          )}
        </FormControl>
        <FormMessage />
      </FormFieldBody>
    </>
  );
}
