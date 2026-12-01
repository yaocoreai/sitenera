import type { ColumnValueRegistry } from "@admin/common/data/column-value";
import type { FormControlRegistry } from "@admin/common/form/types";

type PublishedAppForm = {
  controls: FormControlRegistry;
  columnValues: ColumnValueRegistry;
};

type AppFormSnapshot = {
  published: PublishedAppForm | null;
  error: Error | null;
};

const emptySnapshot: AppFormSnapshot = { published: null, error: null };
let snapshot = emptySnapshot;
let starter: (() => Promise<PublishedAppForm>) | undefined;
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();

function emit(next: AppFormSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function bindAppFormLoader(load: () => Promise<PublishedAppForm>) {
  starter = load;
}

export function subscribeAppForm(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAppFormSnapshot() {
  return snapshot;
}

export function getServerAppFormSnapshot() {
  return emptySnapshot;
}

export function requestAppForm() {
  if (!starter) throw new Error("App form loader is not registered");
  pending ??= starter().then(
    (form) => {
      emit({ published: form, error: null });
    },
    (error: unknown) => {
      emit({
        published: null,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    },
  );
  return pending;
}
