import { t, msg } from "@admin/common/i18n";
import type { CSSProperties, ReactNode } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  type DragEndEvent,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';

import { cn } from '@admin/common/utils/style';


type SortableListProps<Item extends { id: UniqueIdentifier }> = {
  items: Item[];
  onReorder: (items: Item[]) => void;
  renderItem: (item: Item) => ReactNode;
  className?: string;
  itemClassName?: string;
  emptyMessage?: string;
};

type SortableItemProps<Item extends { id: UniqueIdentifier }> = {
  item: Item;
  renderItem: (item: Item) => ReactNode;
  itemClassName?: string;
};

function SortableItem<Item extends { id: UniqueIdentifier }>({
  item,
  renderItem,
  itemClassName,
}: SortableItemProps<Item>) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn(
        'flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-sm transition-shadow',
        isDragging && 'z-10 shadow-lg',
        itemClassName,
      )}
    >
      <button
        type='button'
        className='mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-input bg-background text-muted-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring/50'
        aria-label={t("Drag to reorder")}
        {...attributes}
        {...listeners}
      >
        <GripVertical className='size-4' />
      </button>
      <div className='min-w-0 flex-1'>{renderItem(item)}</div>
    </li>
  );
}

function SortableList<Item extends { id: UniqueIdentifier }>({
  items,
  onReorder,
  renderItem,
  className,
  itemClassName,
  emptyMessage = msg('No content'),
}: SortableListProps<Item>) {
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;

    if (!over || active.id === over.id) {
      return;
    }

    const oldIndex = items.findIndex((item) => item.id === active.id);
    const newIndex = items.findIndex((item) => item.id === over.id);

    if (oldIndex < 0 || newIndex < 0) {
      return;
    }

    onReorder(arrayMove(items, oldIndex, newIndex));
  }

  if (items.length === 0) {
    return (
      <div className='rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground'>
        {t(emptyMessage)}
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={items} strategy={verticalListSortingStrategy}>
        <ul className={cn('grid gap-3', className)}>
          {items.map((item) => (
            <SortableItem
              key={item.id}
              item={item}
              renderItem={renderItem}
              itemClassName={itemClassName}
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

export { SortableList };
