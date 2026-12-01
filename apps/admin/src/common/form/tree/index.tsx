import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { FieldErrors, FieldValues } from 'react-hook-form';
import { useFormContext, useFormState } from 'react-hook-form';
import { MoreHorizontal, Plus } from 'lucide-react';
import { useCompositeAgentControl } from '@admin/common/form/composite-agent';

import { useOptionalCompositeHost } from '@admin/common/form/composite-host-context';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import {
  joinBindingPath,
  useBindingPathPrefix,
} from '@admin/common/form/field-chrome-context';
import { ObjectFieldsEditor } from '@admin/common/form/object/object-fields-editor';
import { ObjectSummaryMedia, SummaryLine } from '@admin/common/form/object/object-summary-media';
import { readFormPath, withFormPathValue } from '@admin/common/form/form-path';
import { useFormDraftReorder, useFormDraftSource, useTrackedFormDraftTarget, type FormDraftSource, type FormFieldDraftSource } from '@admin/common/form/form-draft-source';
import { formListIndexId, normalizeFormObjectValue, sameFormObjectSummary } from '@admin/common/form/object/object-control-utils';
import type {
  FormControlComponentProps,
  FormControlRegistry,
  FormObjectValue,
  FormObjectSummaryValue,
  FormTreeControlProps,
  FormValueFieldSchema,
} from '@admin/common/form/types';
import { AppTable, type AppTableColumnDef } from '@admin/common/table';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@admin/common/ui/alert-dialog';
import { LabelIconTooltip } from '@admin/common/form/label-icon-tooltip';
import { Button } from '@admin/common/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@admin/common/ui/dropdown-menu';
import {
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { t, useUiText } from '@admin/common/i18n';
import {
  formTreeAddress,
  formTreeNodeAt,
  getFormTreeChildren,
  getFormTreeDepth,
  getFormTreeNodeId,
  getFormTreeSubtreeDepth,
  insertFormTreeNode,
  locateFormTreeAddress,
  mergeFormTreeDraft,
  moveFormTreeNode,
  moveFormTreeNodeInto,
  normalizeFormTreeValue,
  formTreeBindPath,
  formTreeValuePath,
  numberFormTreeNodes,
  removeFormTreeNode,
} from './tree-utils';
import { msg } from "@admin/common/i18n";

function resolveCapability<TValues extends FieldValues>(
  capability: FormTreeControlProps<TValues>['editable'],
  node: FormObjectValue,
  values: TValues,
) {
  return typeof capability === 'function' ? capability(node, values) : (capability ?? true);
}

function collectNodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectNodeText).join("");
  if (typeof node === "object" && "props" in node) {
    return collectNodeText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

function itemActionLabel(uiText: (value: string) => string, template: string | undefined, fallback: string, itemLabel: string) {
  const pattern = template?.trim() ? template : fallback;
  if (!/\{(itemLabel|item|label|value)\}/.test(pattern)) return t(pattern);
  const item = itemLabel.trim() ? uiText(itemLabel) : itemLabel;
  return t(pattern, { itemLabel: item, item, label: item, value: item });
}

function summaryTitleText(title: ReactNode, fallback: string) {
  return collectNodeText(title).replace(/\s+/g, " ").trim() || fallback;
}

function resolveSummary<TValues extends FieldValues>(
  props: FormTreeControlProps<TValues>,
  node: FormObjectValue,
  values: TValues,
  fallbackTitle: string,
): FormObjectSummaryValue {
  const summary = typeof props.summary === 'function' ? props.summary(node, values) : props.summary;
  return summary ?? { title: fallbackTitle };
}

function resolveDefaultNode<TValues extends FieldValues>(
  props: FormTreeControlProps<TValues>,
  values: TValues,
  parent: FormObjectValue | null,
  index: number,
  idKey: string,
) {
  const configured =
    typeof props.defaultValue === 'function' ? props.defaultValue(values, parent, index) : props.defaultValue;
  const node = configured && typeof configured === 'object' && !Array.isArray(configured) ? { ...configured } : {};
  return {
    ...node,
    [idKey]: formListIndexId(index),
    children: numberFormTreeNodes(getFormTreeChildren(node), idKey),
  };
}

type TreeTarget = { nodes: FormObjectValue[]; address: string };

type TreeEditorProps<TValues extends FieldValues> = {
  nodes: FormObjectValue[];
  values: TValues;
  props: FormTreeControlProps<TValues>;
  label: string;
  name: string;
  description?: string;
  placeholder?: string;
  required: boolean;
  fieldLabel: string;
  disabled: boolean;
  controls?: FormControlRegistry<FormObjectValue>;
  errors?: FieldErrors<FormObjectValue>[];
  bindingPathPrefix: string;
  readValue: () => unknown;
  source: FormFieldDraftSource<TValues>;
  onChange: (nodes: FormObjectValue[], leaf?: { path: string; value: unknown; refresh?: boolean }) => void;
};

function TreeNodeSheetFields({
  value,
  source,
  onChange,
  disabled,
  fields,
  columns,
  controls,
  errors,
  bindingPathPrefix,
}: {
  value: FormObjectValue;
  source: FormDraftSource<FormObjectValue | undefined>;
  onChange: (value: FormObjectValue, changedName?: string) => void;
  disabled?: boolean;
  fields: FormTreeControlProps['fields'];
  columns?: FormTreeControlProps['editorColumns'];
  controls?: FormControlRegistry<FormObjectValue>;
  errors?: FieldErrors<FormObjectValue>;
  bindingPathPrefix: string;
}) {
  return (
    <div className="space-y-3">
      <ObjectFieldsEditor
        value={value}
        source={source}
        fields={fields}
        columns={columns ?? 1}
        controls={controls}
        disabled={disabled}
        errors={errors}
        bindingPathPrefix={bindingPathPrefix}
        onChange={onChange}
      />
    </div>
  );
}

// Column width is the text's own width plus the indent and media already
// laid out to its left. A constrained cell's scrollWidth grows with the cell,
// so measure the text range instead; otherwise the column expands forever.
function measureTreeSummaryColumn(root: HTMLElement) {
  let next = 0;
  root.querySelectorAll<HTMLElement>('[data-tree-summary-text]').forEach((text) => {
    const cell = text.closest('td, th');
    if (!cell) return;
    const range = document.createRange();
    range.selectNodeContents(text);
    const textWidth = range.getBoundingClientRect().width;
    const padRight = Number.parseFloat(getComputedStyle(cell).paddingRight) || 0;
    const needed =
      text.getBoundingClientRect().left - cell.getBoundingClientRect().left + textWidth + padRight;
    next = Math.max(next, Math.ceil(needed));
  });
  return next;
}

function TreeEditor<TValues extends FieldValues>({
  nodes,
  values,
  props,
  label,
  name,
  description,
  placeholder,
  required,
  fieldLabel,
  disabled,
  controls,
  errors,
  bindingPathPrefix,
  readValue,
  source,
  onChange,
}: TreeEditorProps<TValues>) {
  const readNodes = () => normalizeFormTreeValue(readValue());
  const readLatestNodes = () => normalizeFormTreeValue(source.read());
  const uiText = useUiText();
  const itemName = fieldLabel.trim() ? uiText(fieldLabel) : fieldLabel;
  const idKey = props.idKey ?? 'id';
  const maxDepth = Math.max(1, props.maxDepth ?? Number.MAX_SAFE_INTEGER);
  const host = useOptionalCompositeHost();
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const [pendingRemove, setPendingRemove] = useState<TreeTarget | null>(null);
  const resolveTarget = (target: TreeTarget, raw: unknown) => {
    const nodes = normalizeFormTreeValue(raw);
    const address = locateFormTreeAddress(target.nodes, target.address, nodes, idKey);
    return address ? { nodes, address } : undefined;
  };
  const readRemovalTarget = useTrackedFormDraftTarget(source, pendingRemove, resolveTarget);
  const dragTarget = useFormDraftReorder(source, resolveTarget);
  const cancelDeferredAction = useRef<(() => void) | null>(null);
  const [summaryColumnSize, setSummaryColumnSize] = useState<number>();
  const bodyRef = useRef<HTMLDivElement>(null);
  const canAddRoot = props.addable !== false && !disabled && Boolean(host);

  useEffect(() => () => cancelDeferredAction.current?.(), []);

  const deferNodeAction = (address: string, run: (target: TreeTarget) => void) => {
    cancelDeferredAction.current?.();
    cancelDeferredAction.current = null;
    let target = resolveTarget({ nodes, address }, source.read());
    if (!target) return;
    const observe = () => {
      if (target) target = resolveTarget(target, source.read());
    };
    const unsubscribe = source.subscribe(observe);
    const timer = window.setTimeout(() => {
      unsubscribe();
      cancelDeferredAction.current = null;
      observe();
      if (target) run(target);
    }, 0);
    cancelDeferredAction.current = () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  };

  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!root || !props.summary) return;
    const measure = () => {
      const next = measureTreeSummaryColumn(root);
      if (next <= 0) return;
      setSummaryColumnSize((current) =>
        current !== undefined && Math.abs(current - next) < 2 ? current : next,
      );
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [nodes, props.summary]);

  const openNodeEditor = (input: {
    nodeId: string;
    nodes: FormObjectValue[];
  }) => {
    if (!host) return false;
    const localAddress = locateFormTreeAddress(input.nodes, input.nodeId, readNodes(), idKey);
    const nodePath = localAddress ? formTreeValuePath(readValue(), localAddress) : undefined;
    let selection: { nodes: FormObjectValue[]; address: string } | undefined = {
      nodes: input.nodes,
      address: input.nodeId,
    };
    const readSelection = () => {
      if (!selection) return undefined;
      const raw = source.read();
      const nodes = normalizeFormTreeValue(raw);
      const address = locateFormTreeAddress(selection.nodes, selection.address, nodes, idKey);
      const node = address ? formTreeNodeAt(nodes, address) : undefined;
      if (!Array.isArray(raw) || !address || !node) {
        selection = undefined;
        return undefined;
      }
      return { raw, nodes, address, node };
    };
    const opening = readSelection();
    if (!opening) return false;
    const summaryTitle = resolveSummary(
      props,
      opening.node,
      values,
      getFormTreeNodeId(opening.node, idKey) || fieldLabel,
    ).title;
    const title = summaryTitleText(summaryTitle, itemName || opening.address);
    const applyNode = (raw: unknown, changedName?: string) => {
      const active = readSelection();
      if (!active || !selection) return;
      const storedValue = readValue();
      const current = normalizeFormTreeValue(storedValue);
      const localAddress = locateFormTreeAddress(selection.nodes, selection.address, current, idKey);
      const base = localAddress ? formTreeNodeAt(current, localAddress) : undefined;
      const leafPath = localAddress ? formTreeValuePath(storedValue, localAddress, changedName) : undefined;
      const latestPath = formTreeValuePath(active.raw, active.address, changedName);
      if (!latestPath) return;
      const nextNode = mergeFormTreeDraft(active.node, normalizeFormObjectValue(raw), idKey);
      const value = changedName ? readFormPath(nextNode, changedName) : nextNode;
      const patched = withFormPathValue(active.raw, latestPath, value);
      selection = { nodes: normalizeFormTreeValue(patched), address: active.address };
      if (!base || !leafPath || latestPath !== leafPath) {
        onChange(patched);
        return;
      }
      const fallback = getFormTreeNodeId(base, idKey) || fieldLabel;
      const currentValues = valuesRef.current;
      const refresh = !sameFormObjectSummary(
        resolveSummary(props, base, currentValues, fallback),
        resolveSummary(props, nextNode, currentValues, fallback),
      );
      onChange(patched, { path: leafPath, value, refresh });
    };
    const nodeSource = {
      read: () => {
        const active = readSelection();
        if (!active) return undefined;
        selection = { nodes: active.nodes, address: active.address };
        return active.node;
      },
      subscribe: source.subscribe,
      agentAccess: source.agentAccess,
      readFieldError: (name: string) => {
        const active = readSelection();
        const path = active && formTreeValuePath(active.raw, active.address, name);
        return path ? source.readFieldError?.(path) : undefined;
      },
      beforeWrite: () => {
        const blocked = source.beforeWrite?.();
        if (blocked) return blocked;
        const active = readSelection();
        if (!active) return "draft_target_removed";
        const values = source.readParent();
        if (!values || !resolveCapability(props.editable, active.node, values)) return "nested_target_unavailable";
      },
    };
    const frame = {
      title,
      description,
      breadcrumbLabel: title,
      value: opening.node,
      disabled,
      onLiveChange: applyNode,
      render: ({
        value: draft,
        onChange: onDraftChange,
        disabled: frameDisabled,
      }: {
        value: unknown;
        onChange: (value: unknown, changedName?: string) => void;
        disabled?: boolean;
      }) => (
        <TreeNodeSheetFields
          value={normalizeFormObjectValue(draft)}
          source={nodeSource}
          fields={props.fields}
          columns={props.editorColumns}
          controls={controls}
          disabled={frameDisabled}
          errors={nodePath ? readFormPath(errors, nodePath) as FieldErrors<FormObjectValue> | undefined : undefined}
          bindingPathPrefix={`${bindingPathPrefix}.${formTreeBindPath(opening.address)}`}
          onChange={(next, changedName) => onDraftChange(next, changedName)}
        />
      ),
    };
    if (host.isOpen) host.push(frame);
    else host.openRoot(frame);
    return true;
  };

  useCompositeAgentControl(name, {
    list: (parent, offset, limit) => {
      const latest = readLatestNodes();
      const node = parent ? formTreeNodeAt(latest, parent) : undefined;
      if (parent && !node) return;
      const values = source.readParent();
      if (!values) return;
      const siblings = node ? getFormTreeChildren(node) : latest;
      return { total: siblings.length, items: siblings.slice(offset, offset + limit).map((value, index) => ({
        address: formTreeAddress(parent ?? null, offset + index),
        position: offset + index + 1,
        value,
        editable: resolveCapability(props.editable, value, values),
        childCount: getFormTreeChildren(value).length,
      })) };
    },
    open: (address) => {
      if (!address) return false;
      const latest = readLatestNodes();
      const node = formTreeNodeAt(latest, address);
      const values = source.readParent();
      return Boolean(node && values && resolveCapability(props.editable, node, values) &&
        openNodeEditor({ nodeId: address, nodes: latest }));
    },
  }, !disabled && Boolean(host));

  const beginAdd = (target: TreeTarget | null) => {
    const current = target?.nodes ?? readLatestNodes();
    const latestParent = target?.address ?? null;
    const parent = latestParent ? (formTreeNodeAt(current, latestParent) ?? null) : null;
    const siblings = parent ? getFormTreeChildren(parent) : current;
    const draft = resolveDefaultNode(props, values, parent, siblings.length, idKey);
    const next = insertFormTreeNode(current, latestParent, draft, idKey);
    const address = formTreeAddress(latestParent, siblings.length);
    onChange(next);
    openNodeEditor({
      nodeId: address,
      nodes: next,
    });
  };

  const dataColumns: AppTableColumnDef<FormObjectValue>[] = props.summary
    ? [
        {
          id: '__tree_summary__',
          header: () => <span data-tree-summary-text>{t("Summary")}</span>,
          ...(summaryColumnSize ? { size: summaryColumnSize } : {}),
          meta: { autoWidth: true },
          cell: ({ row }) => {
            const nodeId = getFormTreeNodeId(row.original, idKey);
            const summary = resolveSummary(props, row.original, values, nodeId);
            const titleText = summaryTitleText(summary.title, nodeId);
            return (
              <div className="flex min-w-0 items-center gap-3 py-1">
                <ObjectSummaryMedia
                  className="size-10"
                  image={summary.image}
                  icon={summary.icon}
                  media={summary.media}
                  fallbackAlt={titleText}
                />
                <div className="min-w-0">
                  {summary.title ? (
                    <SummaryLine
                      data-tree-summary-text
                      className={
                        typeof summary.title === "string"
                          ? "truncate font-medium"
                          : "flex min-w-0 items-center gap-1 font-medium"
                      }
                    >
                      {summary.title}
                    </SummaryLine>
                  ) : null}
                  {summary.description ? (
                    <SummaryLine
                      data-tree-summary-text
                      className="truncate text-sm text-muted-foreground"
                    >
                      {summary.description}
                    </SummaryLine>
                  ) : null}
                </div>
              </div>
            );
          },
        },
      ]
    : (props.columns ?? []);

  const columns: AppTableColumnDef<FormObjectValue>[] = [
    ...dataColumns,
    {
      id: '__tree_object_actions__',
      header: '',
      enableHiding: false,
      size: 40,
      meta: {
        pin: 'right',
        label: 'Actions',
        className: 'whitespace-nowrap bg-card',
        headerClassName: 'whitespace-nowrap bg-muted/50',
      },
      cell: ({ row }) => {
        const node = row.original;
        const nodeId = row.id;
        const depth = getFormTreeDepth(nodes, nodeId) ?? 1;
        const editable = resolveCapability(props.editable, node, values);
        const removable = resolveCapability(props.removable, node, values);
        const canAddChild = props.addable !== false && depth < maxDepth;
        const hasActions = canAddChild || editable || removable;
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled || !host || !hasActions}
                aria-label={t("{name} actions", { name: nodeId })}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
              {canAddChild ? (
                <DropdownMenuItem
                  disabled={disabled || !host}
                  onSelect={() => deferNodeAction(nodeId, beginAdd)}
                >
                  {itemActionLabel(uiText, props.addChildActionLabel, msg("Add child"), fieldLabel)}
                </DropdownMenuItem>
              ) : null}
              {editable ? (
                <DropdownMenuItem
                  disabled={disabled || !host}
                  onSelect={() => deferNodeAction(nodeId, (target) => openNodeEditor({ nodeId: target.address, nodes: target.nodes }))}
                >
                  {t("Edit")}</DropdownMenuItem>
              ) : null}
              {removable ? (
                <DropdownMenuItem
                  disabled={disabled || !host}
                  className="text-destructive focus:text-destructive"
                  onSelect={() => deferNodeAction(nodeId, setPendingRemove)}
                >
                  {t("Delete")}</DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];

  return (
    <>
      <FormFieldHeader
        label={label}
        required={required}
        description={description}
        trailing={
          props.addable !== false ? (
            <LabelIconTooltip label={itemActionLabel(uiText, props.addActionLabel, "Add", fieldLabel)}>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={!canAddRoot}
                aria-label={itemActionLabel(uiText, props.addActionLabel, "Add", fieldLabel)}
                onClick={() => beginAdd(null)}
              >
                <Plus />
              </Button>
            </LabelIconTooltip>
          ) : null
        }
      />
      <FormFieldBody ref={bodyRef} className="w-full min-w-0 max-w-full space-y-3 overflow-hidden">
        {nodes.length > 0 ? (
          <AppTable<FormObjectValue>
            data={nodes}
            columns={columns}
            getRowId={(_node, index, parent) => formTreeAddress(parent?.id ?? null, index)}
            rowKeysArePositional
            emptyMessage={props.emptyStateText
              ? itemActionLabel(uiText, props.emptyStateText, props.emptyStateText, fieldLabel)
              : t("No {itemName} added yet.", { itemName })}
            enableColumnPinning
            pinColumnsOnNarrow
            pinUtilityColumns={false}
            enableRowReorder={props.sortable !== false}
            disableRowReorder={disabled}
            rowClassName={(node) =>
              !disabled && host && resolveCapability(props.editable, node, values)
                ? "cursor-pointer"
                : undefined
            }
            onRowDoubleClick={(row) => {
              if (disabled || !host || !resolveCapability(props.editable, row.original, values)) return;
              openNodeEditor({ nodeId: row.id, nodes });
            }}
            onRowReorderStart={(address) => dragTarget.start({ nodes, address })}
            onRowReorderOver={(address) => dragTarget.hover(address, address === null ? undefined : { nodes, address })}
            onRowReorderFinish={dragTarget.finish}
            onDataReorder={(_, meta) => {
              const drop = dragTarget.readDrop(meta.overId);
              if (!drop) return;
              const { nodes: current, address: from } = drop.moved;
              const to = drop.over.address;
              if (from === to) return;
              const activeNode = formTreeNodeAt(current, from);
              const overDepth = getFormTreeDepth(current, to);
              if (!activeNode || !overDepth) return;
              const moveIntoTarget = meta.horizontalOffset >= 12;
              const nextDepth = moveIntoTarget ? overDepth + 1 : overDepth;
              if (nextDepth + getFormTreeSubtreeDepth(activeNode) - 1 > maxDepth) return;
              const moved = moveIntoTarget
                ? moveFormTreeNodeInto(current, from, to, idKey)
                : moveFormTreeNode(current, from, to, idKey);
              if (moved) onChange(moved);
            }}
            tree={{
              getSubRows: getFormTreeChildren,
              defaultExpanded: true,
              allowRowReparent: true,
            }}
          />
        ) : (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-6 text-center">
            <p className="text-sm text-muted-foreground">
              {placeholder
                ? t(placeholder)
                : props.emptyStateText
                  ? itemActionLabel(uiText, props.emptyStateText, props.emptyStateText, fieldLabel)
                  : t("No {itemName} added yet.", { itemName })}
            </p>
          </div>
        )}

        <AlertDialog open={pendingRemove !== null} onOpenChange={(open) => !open && setPendingRemove(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Delete {item}?", { item: itemName || uiText(props.itemLabel ?? "item") })}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("This node and all of its children will be removed. This action cannot be undone.")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (!pendingRemove) return;
                  setPendingRemove(null);
                  const target = readRemovalTarget();
                  if (!target) return;
                  const latest = readLatestNodes();
                  const address = locateFormTreeAddress(target.nodes, target.address, latest, idKey);
                  if (address) onChange(removeFormTreeNode(latest, address, idKey));
                }}
              >
                {t("Delete")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <FormMessage />
      </FormFieldBody>
    </>
  );
}

export default function FormTreeControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
  controls,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const { getValues, getFieldState } = methods;
  const parentBindingPath = useBindingPathPrefix();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = (fieldSchema.props ?? {}) as unknown as FormTreeControlProps<TValues>;
  const bindingPathPrefix = joinBindingPath(
    parentBindingPath,
    String(boundFieldSchema.name),
  );
  const [storedValue, commit] = useStoredFieldValue(methods, boundFieldSchema.name);
  const source = useFormDraftSource(methods, boundFieldSchema, disabled);
  const formState = useFormState({ control: methods.control, name: boundFieldSchema.name });
  const fieldState = getFieldState(boundFieldSchema.name, formState);
  const nodes = normalizeFormTreeValue(storedValue);

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      <FormItem>
        <TreeEditor
          nodes={nodes}
          values={getValues()}
          props={props}
          label={boundFieldSchema.label}
          name={boundFieldSchema.name}
          description={fieldSchema.description}
          placeholder={fieldSchema.placeholder ? t(fieldSchema.placeholder) : undefined}
          required={Boolean(fieldSchema.required)}
          fieldLabel={props.itemLabel ?? boundFieldSchema.label}
          disabled={disabled}
          controls={controls as FormControlRegistry<FormObjectValue> | undefined}
          errors={Array.isArray(fieldState.error) ? (fieldState.error as FieldErrors<FormObjectValue>[]) : undefined}
          bindingPathPrefix={bindingPathPrefix}
          readValue={() => getValues(boundFieldSchema.name)}
          source={source}
          onChange={commit}
        />
      </FormItem>
    </FormFieldScope>
  );
}
