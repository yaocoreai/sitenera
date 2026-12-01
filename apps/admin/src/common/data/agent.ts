import type { AssistantJson } from "@admin/api/modules/ai";
import { t, translateNode } from "@admin/common/i18n";
import { Children, isValidElement, type ReactNode } from "react";
import { z } from "zod";
import { definePageAction, type PageAgent } from "../agent/runtime.ts";
import { isBatchActionDisabled, isBatchMenuDisabled } from "./data-batch.ts";
import type { AppDataCursorPaginationProps, AppDataPaginationProps, AppDataToolbarSelectionProps } from "./types.ts";

type State = {
  filterVisible?: boolean;
  setFilterVisible?: (visible: boolean) => void;
  filterCount?: number;
  selectedCount?: number;
  pagination?: AppDataPaginationProps;
  cursor?: AppDataCursorPaginationProps;
  pageSizes?: readonly number[];
  batch?: { selection: AppDataToolbarSelectionProps; presentation: "menu" | "toolbar" };
  filterInspection?: PageAgent["actions"][string];
};

const noArgs = z.strictObject({});

function readLabel(node: ReactNode): string {
  return Children.toArray(node).map((part) => {
    if (typeof part === "string" || typeof part === "number") return String(part);
    if (!isValidElement<{ children?: ReactNode; hidden?: boolean; "aria-hidden"?: boolean | string }>(part)) return "";
    const props = part.props;
    return part.type === "svg" || props.hidden || props["aria-hidden"] === "true" || props["aria-hidden"] === true
      ? "" : readLabel(props.children);
  }).join("");
}

function batchLabel(label: ReactNode) {
  return readLabel(translateNode(label)).replace(/\s+/g, " ").trim().slice(0, 160) || null;
}

export function dataAgent({ filterVisible, setFilterVisible, filterCount, selectedCount, pagination, cursor, pageSizes, batch, filterInspection }: State): PageAgent {
  const isLocked = pagination?.isLocked ?? cursor?.isLocked;
  const locked = Boolean(isLocked?.());
  const changePageSize = pagination?.onPageSizeChange ?? cursor?.onPageSizeChange;
  const availablePageSizes = !locked && changePageSize ? pageSizes ?? [] : [];
  const paging: AssistantJson = pagination
    ? { mode: "numbered", page: pagination.page, totalPages: pagination.totalPages, total: pagination.total, pageSize: pagination.pageSize ?? null, disabled: locked || !pagination.onPageChange }
    : cursor ? { mode: "cursor", page: cursor.page, hasNext: cursor.hasNext, total: cursor.total ?? null, pageSize: cursor.pageSize ?? null, disabled: locked || Boolean(cursor.disabled) } : null;
  const context = {
    control: pagination || cursor ? "pagination" : setFilterVisible ? "filter-toolbar" : "view",
    filterVisible: filterVisible ?? null,
    filterCount: filterCount ?? null,
    selectedCount: selectedCount ?? null,
    page: pagination?.page ?? cursor?.page ?? null,
  };
  const actions: Record<string, PageAgent["actions"][string]> = {
    inspect: definePageAction({
      readOnly: true,
      description: "Read this data control’s filter, selection, or paging state. Null means the control does not report that value.",
      input: noArgs,
      run: () => ({ status: "ok", output: { ...context, paging, pageSizes: availablePageSizes } }),
    }),
  };
  if (filterInspection) actions.readFilters = filterInspection;
  const batchActions = batch?.selection.actions;
  if (batch && batchActions?.length) {
    const { selection, presentation } = batch;
    actions.readBatchActions = definePageAction({
      readOnly: true,
      description: "Discover the batch actions for this data control’s current selection, including disabled actions and any action that can run without selected rows. Use a separately registered page action to execute an operation.",
      input: z.strictObject({
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(25).default(25),
      }),
      run: ({ offset, limit }) => ({
        status: "ok",
        output: {
          selectedCount: selection.count,
          presentation,
          menuDisabled: presentation === "menu" ? isBatchMenuDisabled(selection) : null,
          actions: batchActions.slice(offset, offset + limit).map((action) => ({
            key: action.key,
            label: batchLabel(action.label),
            disabled: isBatchActionDisabled(action, selection.count),
            requiresSelection: action.requiresSelection !== false,
            destructive: action.variant === "destructive",
          })),
          clearSelection: presentation === "menu" && selection.onClear
            ? { label: batchLabel(selection.clearLabel || t("Clear selection")), disabled: selection.count <= 0 }
            : null,
          nextOffset: offset + limit < batchActions.length ? offset + limit : null,
        },
      }),
    });
  }
  if (setFilterVisible) actions.setFiltersVisible = definePageAction({
    interfaceOnly: true,
    description: "Open or close the existing filter panel for this data view.",
    input: z.strictObject({ visible: z.boolean() }),
    run: ({ visible }) => {
      setFilterVisible(visible);
      return { status: "ok", output: { requestedVisible: visible } };
    },
  });
  const goToPage = pagination?.onPageChange;
  if (!locked && pagination && goToPage) actions.goToPage = definePageAction({
    interfaceOnly: true,
    title: "Go to data page",
    description: "Navigate to an existing numbered page of this data view.",
    input: z.strictObject({ page: z.number().int().min(1) }),
    output: z.strictObject({ requestedPage: z.number().int().min(1) }),
    run: ({ page }) => {
      if (isLocked?.() || page > pagination.totalPages) return { status: "unavailable" };
      goToPage(page);
      return { status: "ok", outcome: "requested", output: { requestedPage: page } };
    },
  });
  if (!locked && !pagination && cursor && !cursor.disabled) actions.movePage = definePageAction({
    interfaceOnly: true,
    description: "Navigate to the previous or next page of this cursor-paginated data view.",
    input: z.strictObject({ direction: z.enum(["previous", "next"]) }),
    run: ({ direction }) => {
      if (isLocked?.() || (direction === "previous" ? cursor.page <= 1 : !cursor.hasNext)) return { status: "unavailable" };
      if (direction === "previous") cursor.onPrevious();
      else cursor.onNext();
      return { status: "ok", outcome: "requested", output: { requestedDirection: direction } };
    },
  });
  if (changePageSize && availablePageSizes.length) actions.setPageSize = definePageAction({
    interfaceOnly: true,
    description: "Change the rows per page to an option returned by this data control’s inspect action.",
    input: z.strictObject({ pageSize: z.number().int().min(1) }),
    run: ({ pageSize }) => {
      if (isLocked?.() || !availablePageSizes.includes(pageSize)) return { status: "unavailable" };
      changePageSize(pageSize);
      return { status: "ok", output: { requestedPageSize: pageSize } };
    },
  });
  return { context, actions };
}
