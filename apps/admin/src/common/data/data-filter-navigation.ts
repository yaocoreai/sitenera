import type { Location, NavigateFunction } from "react-router";

type FilterSearchBatch = {
  params: URLSearchParams;
  lastSearch: string;
  scheduled: boolean;
};

const pendingSearches = new WeakMap<Location, FilterSearchBatch>();

export function queueDataFilterSearch(
  location: Location,
  navigate: NavigateFunction,
  param: string,
  value: string | undefined,
) {
  let pending = pendingSearches.get(location);
  if (!pending) {
    const params = new URLSearchParams(location.search);
    pending = { params, lastSearch: params.toString(), scheduled: false };
    pendingSearches.set(location, pending);
  }

  const batch = pending;
  if (value === undefined) batch.params.delete(param);
  else batch.params.set(param, value);
  if (batch.scheduled) return;
  batch.scheduled = true;
  queueMicrotask(() => {
    batch.scheduled = false;
    const search = batch.params.toString();
    if (search === batch.lastSearch) return;
    batch.lastSearch = search;
    void Promise.resolve(navigate({ search, hash: location.hash }, { state: location.state, preventScrollReset: true }))
      .catch(() => {
        if (batch.lastSearch === search) pendingSearches.delete(location);
      });
  });
}
