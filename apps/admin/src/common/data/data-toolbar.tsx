import { useComponentAgent } from "../agent/components";
import { dataAgent } from "./agent";
import { Filter } from 'lucide-react';

import type { AppDataToolbarAction, AppDataToolbarProps } from '@admin/common/data/types';
import { translateNode } from '@admin/common/i18n';
import { Button } from '@admin/common/ui/button';
import { cn } from '@admin/common/utils/style';

function ActionButton({ action }: { action: AppDataToolbarAction }) {
  return (
    <Button
      type='button'
      variant={action.variant ?? 'outline'}
      size={action.size ?? 'sm'}
      disabled={action.disabled}
      onClick={() => void action.onClick?.()}
    >
      {action.icon}
      {translateNode(action.label)}
    </Button>
  );
}

export function AppDataToolbar({
  left,
  right,
  leftActions = [],
  rightActions = [],
  selection,
  showFilterToggle = false,
  isFilterVisible = false,
  onToggleFilter,
  filterToggleLabel = 'Filters',
  filterCount = 0,
  className,
}: AppDataToolbarProps) {
  const hasSelectionContent = Boolean(selection && selection.count > 0);
  const hasActions =
    hasSelectionContent ||
    showFilterToggle ||
    leftActions.length > 0 ||
    rightActions.length > 0 ||
    Boolean(left);
  const hasColumnContent = Boolean(right);

  useComponentAgent("data", () => dataAgent({
    filterVisible: showFilterToggle ? isFilterVisible : undefined,
    filterCount,
    selectedCount: selection?.count,
    batch: selection && hasSelectionContent ? { selection, presentation: "toolbar" } : undefined,
    setFilterVisible: showFilterToggle && onToggleFilter
      ? (visible) => {
        if (visible !== isFilterVisible) onToggleFilter();
      }
      : undefined,
  }), hasActions || hasColumnContent);

  if (!hasActions && !hasColumnContent) {
    return null;
  }

  const actions = hasActions ? (
    <div
      className={
        hasColumnContent
          ? 'contents md:col-start-1 md:row-start-1 md:flex md:min-w-0 md:flex-wrap md:items-center md:gap-2'
          : 'flex min-w-0 flex-wrap items-center gap-2'
      }
    >
      {showFilterToggle ? (
        <Button
          type='button'
          variant={isFilterVisible ? 'secondary' : 'outline'}
          size='sm'
          onClick={onToggleFilter}
        >
          <Filter className='size-4' />
          {translateNode(filterToggleLabel)}
          {filterCount > 0 ? (
            <span className='rounded-full bg-background/80 px-1.5 py-0.5 text-[11px] leading-none'>
              {filterCount}
            </span>
          ) : null}
        </Button>
      ) : null}

      {leftActions.map((action) => (
        <ActionButton key={action.key} action={action} />
      ))}

      {rightActions.map((action) => (
        <ActionButton key={action.key} action={action} />
      ))}

      {hasSelectionContent ? (
        <div className='flex flex-wrap items-center gap-2'>
          {selection?.actions?.map((action) => (
            <ActionButton key={action.key} action={action} />
          ))}
        </div>
      ) : null}

      {left ? <div className='min-w-0'>{left}</div> : null}
    </div>
  ) : null;

  if (!hasColumnContent) {
    return actions ? <div className={className}>{actions}</div> : null;
  }

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 md:grid md:grid-cols-[minmax(0,1fr)_auto] md:items-start',
        className,
      )}
    >
      <div className='shrink-0 empty:hidden md:col-start-2 md:row-start-1'>{right}</div>
      {actions}
    </div>
  );
}
