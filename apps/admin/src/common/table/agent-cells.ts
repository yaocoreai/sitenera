import type { RowActionMenus, RowActionMenuItem } from "../agent/row-action-menu.ts";

export type TableAgentCell = { columnKey: string; text: string; truncated?: true };
export type TableRowAction = RowActionMenuItem & { columnKey: string; kind: "menu" | "button" | "link" };

function* findMountedRows(table: HTMLTableElement | null, rowKeys: readonly string[]) {
  if (!table?.isConnected || !rowKeys.length) return;
  const remaining = new Set(rowKeys);
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      const id = row.dataset.agentRowKey;
      if (!id || !remaining.has(id) || !row.getClientRects().length || row.getAttribute("aria-hidden") === "true") continue;
      yield { id, row };
      remaining.delete(id);
      if (!remaining.size) return;
    }
  }
}

export function readTableCells(
  table: HTMLTableElement | null,
  rowKeys: readonly string[],
  columnKeys: readonly string[],
): ReadonlyMap<string, readonly TableAgentCell[]> {
  const result = new Map<string, readonly TableAgentCell[]>();
  const maxTextLength = 220;
  for (const { id, row } of findMountedRows(table, rowKeys)) {
    const cells = new Map(Array.from(row.cells, (cell) => [cell.dataset.agentColumnKey, cell]));
    result.set(id, columnKeys.flatMap((columnKey): TableAgentCell[] => {
      const cell = cells.get(columnKey);
      if (!cell || !cell.getClientRects().length || cell.getAttribute("aria-hidden") === "true") return [];
      const text = cell.innerText?.replace(/\s+/g, " ").trim();
      if (!text) return [];
      return [{ columnKey, text: text.slice(0, maxTextLength), ...(text.length > maxTextLength ? { truncated: true } : {}) }];
    }));
  }
  return result;
}

const hidden = '[hidden],[aria-hidden="true"],[inert]';
const controls = '[data-agent-menu-id],button,a[href],[role="button"],[role="link"]';

export function readTableRowActions(
  table: HTMLTableElement | null,
  rowKeys: readonly string[],
  menus: RowActionMenus,
): ReadonlyMap<string, readonly TableRowAction[]> {
  const result = new Map<string, readonly TableRowAction[]>();
  for (const { id, row } of findMountedRows(table, rowKeys)) {
    const actions: TableRowAction[] = [];
    for (const cell of row.cells) {
      const columnKey = cell.dataset.agentColumnKey;
      const inline = cell.dataset.agentActions;
      if (!columnKey || inline === "off" || cell.matches(hidden) || !cell.getClientRects().length) continue;
      for (const control of cell.querySelectorAll<HTMLElement>(inline === "inline" ? controls : "[data-agent-menu-id]")) {
        const hiddenParent = control.closest(hidden);
        if (control.closest("table") !== table || (hiddenParent && cell.contains(hiddenParent)) ||
            !control.getClientRects().length || control.ownerDocument.defaultView?.getComputedStyle(control).visibility === "hidden") continue;
        const disabled = control.matches(':disabled,[data-disabled],[aria-disabled="true"]');
        if (control.dataset.agentMenuId) {
          const items = menus.get(control.dataset.agentMenuId)?.() ?? [];
          for (const item of items) actions.push({ ...item, disabled: disabled || item.disabled, columnKey, kind: "menu" });
          continue;
        }
        const label = (control.getAttribute("aria-label") || control.innerText?.trim() || control.title)
          .replace(/\s+/g, " ").trim().slice(0, 160);
        if (label) actions.push({ label, disabled, columnKey, kind: control.matches('a,[role="link"]') ? "link" : "button" });
      }
    }
    result.set(id, actions);
  }
  return result;
}
