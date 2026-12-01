import { z } from "zod";
import type { AssistantBrowserToolRequest, AssistantBrowserToolResult, AssistantChatInput, AssistantJsonObject, AssistantPageAction, AssistantSelection } from "../../../api/modules/ai.ts";
import { sameFormObjectDraftValue } from "../../../common/form/form-draft-merge.ts";
import type { PageActionEffect, PageActionResult, PageAgent, PageAgentRegistration } from "../../../common/agent/runtime.ts";

export type PageLocation = Readonly<{
  key: string;
  page: AssistantChatInput["page"];
  signal: AbortSignal;
  navigation?: Readonly<{ identity: string; search: string; revision: number }>;
}>;

const browserResultLimit = 32_768;
const catalogName = "readActionCatalog";
const catalogInput = z.strictObject({
  after: z.string().min(1).max(64).optional(),
  prefix: z.string().min(1).max(64).optional(),
  cursor: z.uuid().optional(),
}).refine(({ after, cursor }) => !after || !cursor);
const catalogAction: AssistantPageAction = {
  description: "Read current page action definitions. Use prefix to narrow the first page. Pass output.nextCursor as cursor to continue. On invalid_cursor, restart with the original prefix and no cursor. Execute listed actions with the same scope.",
  inputSchema: z.toJSONSchema(catalogInput, { io: "input" }) as AssistantJsonObject,
  effect: "read",
  readOnly: true,
};
const batchName = "readActions";
const batchInput = z.strictObject({ calls: z.array(z.strictObject({
  action: z.string().min(1).max(64), args: z.record(z.string(), z.json()),
})).min(1).max(6) });
const batchAction: AssistantPageAction = {
  title: "Read multiple Admin components",
  description: "Read up to six previously listed read-only actions in this page scope. Useful for reading a data view’s filters and the paired table’s selected rows. Request small pages. Mutations are never accepted.",
  inputSchema: z.toJSONSchema(batchInput, { io: "input" }) as AssistantJsonObject,
  effect: "read",
  readOnly: true,
};

function availableActionNames(agent: PageAgent, canMutate: boolean) {
  const names = Object.keys(agent.actions);
  return canMutate ? names : names.filter((name) => agent.actions[name]!.readOnly);
}

function describeAction({ title, description, inputSchema, outputSchema, effect, readOnly }: AssistantPageAction): AssistantPageAction {
  return {
    description, inputSchema, readOnly: readOnly === true,
    ...(title ? { title } : {}), ...(outputSchema ? { outputSchema } : {}), ...(effect ? { effect } : {}),
  };
}

function actionContract(action: AssistantPageAction) {
  return JSON.stringify([action.readOnly === true, action.effect, action.description, action.inputSchema, action.outputSchema]);
}

function announcedAction(action: AssistantPageAction) {
  return { readOnly: action.readOnly === true, contract: actionContract(action) };
}

export function hasPageChanged(original: PageLocation, current: PageLocation) {
  return original.key !== current.key || original.signal.aborted;
}

function jsonLength(value: object) {
  try {
    return JSON.stringify(value).length;
  } catch {
    return Infinity;
  }
}

function fitsJson(value: object, limit: number) {
  return jsonLength(value) <= limit;
}

function readLayerContext(context: AssistantJsonObject): AssistantJsonObject {
  const { activeModal, confirmationPending } = context;
  return {
    ...(activeModal && fitsJson({ activeModal }, 1000) ? { activeModal } : {}),
    ...(confirmationPending === true ? { confirmationPending } : {}),
  };
}

function modalPath(agent: PageAgent | undefined) {
  const modal = agent?.context.activeModal;
  return modal && typeof modal === "object" && "path" in modal && Array.isArray(modal.path)
    ? modal.path : [];
}

function waitForScopeChange(
  changed: () => boolean,
  subscribe: ((listener: () => void) => () => void) | undefined,
  signal: AbortSignal,
) {
  if (!subscribe || changed() || signal.aborted) return;
  return new Promise<void>((resolve) => {
    const stop = () => {
      clearTimeout(timeout);
      unsubscribe();
      signal.removeEventListener("abort", stop);
      resolve();
    };
    const timeout = setTimeout(stop, 500);
    const unsubscribe = subscribe(() => { if (changed()) stop(); });
    signal.addEventListener("abort", stop, { once: true });
    if (changed() || signal.aborted) stop();
  });
}

export function readRegisteredPageAgent(registration: PageAgentRegistration | null, page: NonNullable<PageLocation["page"]>): PageAgent | undefined {
  if (!registration || registration.signal.aborted) return undefined;
  try {
    return registration.read(page);
  } catch {
    return undefined;
  }
}

function readRegisteredPageAction(registration: PageAgentRegistration, page: NonNullable<PageLocation["page"]>, name: string) {
  if (registration.signal.aborted) return;
  try {
    if (registration.readAction) return registration.readAction(page, name);
    const actions = registration.read(page)?.actions;
    if (actions && Object.hasOwn(actions, name)) return actions[name];
  } catch {
    return undefined;
  }
}

export function readAssistantPageSnapshot(
  page: PageLocation["page"],
  registration: PageAgentRegistration | null,
): Pick<AssistantChatInput, "selection" | "pageContext"> {
  if (page && registration && !registration.signal.aborted) {
    try {
      const agent = registration.readSnapshot ? registration.readSnapshot(page) : registration.read(page);
      return {
        selection: agent?.selection,
        pageContext: agent && fitsJson(agent.context, 16_384) ? agent.context : undefined,
      };
    } catch {
      return {};
    }
  }
  return {};
}

export function readAssistantBrowserTool(
  request: AssistantBrowserToolRequest,
  original: PageLocation,
  current: PageLocation,
  readSelection: ((page: NonNullable<AssistantChatInput["page"]>) => AssistantSelection | undefined) | null,
): AssistantBrowserToolResult {
  const call = { callId: request.callId, kind: request.name };
  const { page } = current;
  if (hasPageChanged(original, current)) return { ...call, status: "page_changed", page };
  if (!page) return { ...call, status: "unavailable" };
  const selection = request.name === "selection" ? readSelection?.(page) : undefined;
  if (request.name === "selection" && !selection) return { ...call, status: "unavailable" };
  return { ...call, status: "ok", page, selection };
}

export function createPageToolHandler(
  original: PageLocation,
  getLocation: () => PageLocation,
  getRegistration: () => PageAgentRegistration | null,
  signal: AbortSignal,
  allowMutation: boolean,
  onActionStart?: (callId: string, effect: PageActionEffect) => void,
  acquireMutation?: () => (() => void) | undefined,
  subscribeToPanels?: (listener: () => void) => () => void,
) {
  let issued: { scope: string; registration: PageAgentRegistration; actions: Map<string, ReturnType<typeof announcedAction>>; catalog?: true } | undefined;
  const catalogCursors = new Map<string, { scope: string; after: string; prefix: string | undefined }>();
  let catalogSignature: string | undefined;
  let mutating = false;
  let activeLocation = original;
  let followQuery: string | undefined;
  let verifyOnly = false;
  const navigationPending = { status: "unavailable", output: { reason: "page_navigation_pending" } } as const;

  function readScope(
    registration: PageAgentRegistration | null,
    page: NonNullable<PageLocation["page"]>,
    canMutate: boolean,
    call: Pick<AssistantBrowserToolResult, "callId" | "kind">,
  ): Omit<AssistantBrowserToolResult, "callId" | "kind"> {
    const agent = readRegisteredPageAgent(registration, page);
    const fallback = { status: "ok" as const, page, actions: {} };
    if (!registration || !agent) {
      issued = undefined;
      return fallback;
    }
    const names = availableActionNames(agent, canMutate);
    const includeBatch = registration.readAction && names.some((name) => agent.actions[name]!.readOnly);
    if (includeBatch && !names.includes(batchName)) names.push(batchName);
    const pageScope = issued?.registration === registration ? issued.scope : undefined;
    const scope = canMutate || names.length > 0 ? pageScope ?? crypto.randomUUID() : undefined;
    const response = { status: "ok" as const, page, context: agent.context, scope };
    let length = jsonLength({ ...call, ...response, actions: {} });
    const entries: [string, AssistantPageAction][] = [];
    for (const name of names) {
      if (length > browserResultLimit) break;
      const action = includeBatch && name === batchName ? batchAction : describeAction(agent.actions[name]!);
      length += JSON.stringify(name).length + 1 + jsonLength(action) + Number(entries.length > 0);
      entries.push([name, action]);
    }
    if (length > browserResultLimit) {
      const layer = readLayerContext(agent.context);
      const context = fitsJson(agent.context, 16_384) ? agent.context : layer;
      const actionCount = names.length;
      if (scope && actionCount) {
        const announced = pageScope && issued ? issued.actions : new Map();
        const hasBatch = names.includes(batchName);
        if (hasBatch) announced.set(batchName, announcedAction(batchAction));
        issued = { scope, registration, actions: announced, catalog: true };
        return {
          status: "ok", page, scope,
          ...(Object.keys(context).length ? { context } : {}),
          actions: { [catalogName]: catalogAction, ...(hasBatch ? { [batchName]: batchAction } : {}) },
          output: { reason: "page_context_too_large", actionCount },
        };
      }
      issued = undefined;
      return { ...fallback, ...(Object.keys(layer).length ? { context: layer } : {}), output: { reason: "page_context_too_large" } };
    }
    issued = scope ? { scope, registration, actions: new Map(entries.map(([name, action]) => [name, announcedAction(action)])) } : undefined;
    return { ...response, actions: Object.fromEntries(entries) };
  }

  async function readBackControl(
    registration: PageAgentRegistration,
    page: NonNullable<PageLocation["page"]>,
    target: NonNullable<PageActionResult["readBackControl"]>,
    expectedParent: ReturnType<typeof modalPath>,
    signal: AbortSignal,
  ): Promise<AssistantJsonObject> {
    const unavailable = { status: "unavailable", reason: "parent_control_unavailable" };
    const agent = readRegisteredPageAgent(registration, page);
    if (JSON.stringify(modalPath(agent)) !== JSON.stringify(expectedParent) || signal.aborted) return unavailable;
    const components = agent?.context.components;
    const form = Array.isArray(components) ? components.find((component) =>
      component && typeof component === "object" && !Array.isArray(component) &&
      component.kind === "form" && component.id === target.formId) : undefined;
    if (!form) return unavailable;
    const prefix = `form.${target.formId}.`;
    const inspect = readRegisteredPageAction(registration, page, prefix + "inspect");
    const read = readRegisteredPageAction(registration, page, prefix + "readControlValue");
    if (!inspect?.readOnly || !read?.readOnly) return unavailable;
    const inspected = await inspect.execute({}, signal);
    const result = "output" in inspected ? inspected.output : undefined;
    if (inspected.status !== "ok" || !result || typeof result !== "object" || !("draftRevision" in result) ||
        typeof result.draftRevision !== "string" || signal.aborted || registration !== getRegistration()) return unavailable;
    const { draftRevision } = result;
    let value = "";
    let offset = 0;
    while (value.length <= 20_000) {
      const stored = await read.execute({ path: [target.field], draftRevision, offset }, signal);
      const payload = "output" in stored ? stored.output : undefined;
      if (stored.status !== "ok" || !payload || typeof payload !== "object" ||
          !("value" in payload) || typeof payload.value !== "string" || !("nextOffset" in payload) ||
          signal.aborted || registration !== getRegistration()) return unavailable;
      if (!("format" in payload) || payload.format !== "json") return unavailable;
      value += payload.value;
      if (payload.nextOffset === null && value.length <= 20_000) {
        const actual: unknown = JSON.parse(value);
        const matches = sameFormObjectDraftValue(target.expected, actual);
        return {
          status: matches ? "ok" : "mismatch", ...(target.formPath ? { formPath: target.formPath } : {}), draftRevision,
          value: { ...payload, value, nextOffset: null },
        };
      }
      if (typeof payload.nextOffset !== "number" || payload.nextOffset <= offset ||
          payload.nextOffset !== offset + payload.value.length) break;
      offset = payload.nextOffset;
    }
    return { status: "unavailable", reason: "parent_control_read_limit" };
  }

  function followNavigation(location: PageLocation) {
    const before = activeLocation.navigation;
    const after = location.navigation;
    if (followQuery === undefined || !before || !after || !location.page || after.identity !== before.identity ||
        after.revision !== before.revision + 1 || after.search !== followQuery ||
        location.page.pageId !== activeLocation.page?.pageId || location.page.view !== activeLocation.page.view ||
        location.page.guideSlug !== activeLocation.page.guideSlug) return false;
    activeLocation = location;
    followQuery = undefined;
    issued = undefined;
    verifyOnly = true;
    return true;
  }
  async function handleTool(event: AssistantBrowserToolRequest, requestSignal?: AbortSignal): Promise<AssistantBrowserToolResult> {
    const call = { callId: event.callId, kind: event.name };
    const invocationSignal = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
    const current = getLocation();
    const { page } = current;
    const { request, expiresAt } = event;
    if (hasPageChanged(activeLocation, current) && !followNavigation(current)) return { ...call, status: "page_changed", page };
    if (!page || !request || invocationSignal.aborted || !expiresAt || expiresAt <= Date.now()) {
      return { ...call, status: "unavailable" };
    }
    if (followQuery !== undefined) {
      return { ...call, ...navigationPending };
    }
    const canMutate = allowMutation && !verifyOnly;
    const registration = getRegistration();
    if (request.op === "read") return { ...call, ...readScope(registration, page, canMutate, call) };
    if (!issued) return { ...call, status: "invalid_args" };
    if (issued.scope !== request.scope || registration !== issued.registration) {
      return { ...call, status: "page_changed", page, output: { reason: "action_scope_changed" } };
    }
    if (issued.catalog && request.action === catalogName) {
      const parsed = catalogInput.safeParse(request.args);
      if (!parsed.success) return { ...call, status: "invalid_args" };
      const agent = readRegisteredPageAgent(registration, page);
      if (!agent) return { ...call, status: "unavailable" };
      const keys = availableActionNames(agent, canMutate).filter((name) => name !== catalogName).sort();
      const signature = keys.join("\n");
      if (signature !== catalogSignature) {
        catalogSignature = signature;
        catalogCursors.clear();
      }
      const continuation = parsed.data.cursor ? catalogCursors.get(parsed.data.cursor) : undefined;
      if (parsed.data.cursor && (!continuation || continuation.scope !== issued.scope ||
          (parsed.data.prefix !== undefined && parsed.data.prefix !== continuation.prefix))) {
        return { ...call, status: "invalid_args", output: { reason: "invalid_cursor" } };
      }
      const after = continuation?.after ?? parsed.data.after;
      const prefix = continuation?.prefix ?? parsed.data.prefix;
      const names: string[] = [];
      for (const name of keys) {
        if ((after && name <= after) || (prefix && !name.startsWith(prefix))) continue;
        names.push(name);
        if (names.length === 17) break;
      }
      const batch: { name: string; action: AssistantPageAction | null }[] = [];
      let pageLength = 2;
      for (const name of names.slice(0, 16)) {
        const action = describeAction(agent.actions[name]!);
        const actionLength = jsonLength(action);
        const fits = actionLength <= 16_000;
        const itemLength = '{"name":'.length + JSON.stringify(name).length + ',"action":'.length + (fits ? actionLength : "null".length) + 2;
        if (batch.length && pageLength + itemLength > 22_000) break;
        batch.push({ name, action: fits ? action : null });
        pageLength += itemLength;
      }
      for (const item of batch) {
        if (item.action) issued.actions.set(item.name, announcedAction(item.action));
      }
      const namespaces = new Set(batch.map(({ name }) => name.split(".", 2).join(".")));
      const mounted = agent.context.components;
      const components = Array.isArray(mounted) ? mounted.flatMap((item: unknown) => {
        if (!item || typeof item !== "object" || !("kind" in item) || !("id" in item) ||
          typeof item.kind !== "string" || typeof item.id !== "string" || !namespaces.has(`${item.kind}.${item.id}`)) return [];
        const component = item as AssistantJsonObject;
        const context = Object.fromEntries(["kind", "id", "dataView", "sheetPath", "control", "label", "fieldPath"]
          .flatMap((key) => Object.hasOwn(component, key) ? [[key, component[key]]] : []));
        return [context];
      }) : [];
      const layer = readLayerContext(agent.context);
      const nextAfter = batch.length < names.length ? batch.at(-1)?.name ?? null : null;
      const nextCursor = nextAfter ? crypto.randomUUID() : undefined;
      if (nextCursor && nextAfter) {
        if (catalogCursors.size >= 64) catalogCursors.delete(catalogCursors.keys().next().value!);
        catalogCursors.set(nextCursor, { scope: issued.scope, after: nextAfter, prefix });
      }
      onActionStart?.(call.callId, "read");
      const response = {
        ...call, status: "ok", page, scope: issued.scope,
        ...(Object.keys(layer).length ? { context: layer } : {}),
        actions: Object.fromEntries(batch.flatMap(({ name, action }) => action ? [[name, action]] : [])),
        output: {
          nextAfter, ...(nextCursor ? { nextCursor } : {}),
          unavailableActions: batch.flatMap(({ name, action }) => action ? [] : [name]),
        },
      } satisfies AssistantBrowserToolResult;
      if (components.length && fitsJson(components, 8000)) {
        const withComponents = { ...response, context: { ...layer, components } };
        if (fitsJson(withComponents, browserResultLimit)) return withComponents;
      }
      return response;
    }
    if (registration.readAction && request.action === batchName) {
      const announced = issued.actions;
      if (!announced.has(batchName)) return { ...call, status: "unavailable" };
      const parsed = batchInput.safeParse(request.args);
      if (!parsed.success) return { ...call, status: "invalid_args" };
      if (parsed.data.calls.some(({ action }) => !announced.get(action)?.readOnly)) {
        return { ...call, status: "unavailable", output: { reason: "batch_requires_listed_reads" } };
      }
      const batchSignal = AbortSignal.any([invocationSignal, registration.signal, current.signal, AbortSignal.timeout(Math.max(0, expiresAt - Date.now()))]);
      onActionStart?.(call.callId, "read");
      const results: (Pick<AssistantBrowserToolResult, "status" | "output"> & { action: string })[] = parsed.data.calls.map(({ action }) => ({
        action, status: "unavailable", output: { reason: "batch_item_output_too_large" },
      }));
      const response = { ...call, status: "ok", page, output: { results } } satisfies AssistantBrowserToolResult;
      for (const [index, { action: name, args }] of parsed.data.calls.entries()) {
        if (batchSignal.aborted || followQuery !== undefined || registration !== getRegistration() || hasPageChanged(current, getLocation())) break;
        const action = readRegisteredPageAction(registration, page, name);
        if (!action || !action.readOnly || actionContract(action) !== announced.get(name)?.contract) {
          results[index] = { action: name, status: "unavailable", output: { reason: action ? "action_contract_changed" : "action_unavailable" } };
          continue;
        }
        try {
          const result = await action.execute(args, batchSignal);
          const omitted = results[index]!;
          results[index] = { action: name, status: result.status, ...("output" in result ? { output: result.output } : {}) };
          if (!fitsJson(response, browserResultLimit)) results[index] = omitted;
        } catch {
          results[index] = { action: name, status: "failed" };
        }
      }
      if (hasPageChanged(current, getLocation()) || registration !== getRegistration()) {
        return { ...call, status: "page_changed", page: getLocation().page, output: { reason: "action_scope_changed" } };
      }
      if (batchSignal.aborted) return { ...call, status: "unavailable" };
      if (followQuery !== undefined) return { ...call, ...navigationPending };
      return response;
    }
    const announced = issued.actions.get(request.action);
    const action = announced && readRegisteredPageAction(registration, page, request.action);
    if (action && actionContract(action) !== announced?.contract) {
      return { ...call, status: "unavailable", output: { reason: "action_contract_changed" } };
    }
    if (!action || (!action.readOnly && (!canMutate || mutating))) {
      return { ...call, status: "unavailable" };
    }
    const callSignal = AbortSignal.any([invocationSignal, AbortSignal.timeout(Math.max(0, expiresAt - Date.now()))]);
    const actionSignal = AbortSignal.any([callSignal, current.signal, registration.signal]);
    const releaseMutation = action.readOnly ? undefined : acquireMutation?.();
    if (!action.readOnly && acquireMutation && !releaseMutation) return { ...call, status: "unavailable" };
    if (!action.readOnly) {
      mutating = true;
      followQuery = undefined;
    }
    try {
      const before = action.completesOnComponentClose ? modalPath(readRegisteredPageAgent(registration, page)) : [];
      const effect = action.readOnly ? "read" : action.interfaceOnly ? "interface" : "unclassified";
      const result = await action.execute(request.args, actionSignal, () => onActionStart?.(call.callId, effect));
      if (result.status === "ok" && result.readBackControl && action.completesOnComponentClose && before.length > 0) {
        const expectedParent = before.slice(0, -1);
        const isParent = (candidate: PageAgentRegistration | null) =>
          candidate !== registration && JSON.stringify(modalPath(readRegisteredPageAgent(candidate, page))) === JSON.stringify(expectedParent);
        await waitForScopeChange(() => isParent(getRegistration()), subscribeToPanels, AbortSignal.any([callSignal, current.signal]));
        const parent = getRegistration();
        if (callSignal.aborted) return { ...call, status: "unavailable" };
        const latest = getLocation();
        if (hasPageChanged(current, latest)) return { ...call, status: "page_changed", page: latest.page };
        const draftReadBack = parent && isParent(parent)
          ? await readBackControl(parent, page, result.readBackControl, expectedParent,
              AbortSignal.any([callSignal, current.signal, parent.signal]))
              .catch(() => ({ status: "unavailable", reason: "parent_control_unavailable" }))
          : { status: "unavailable", reason: "parent_scope_pending" };
        if (callSignal.aborted) return { ...call, status: "unavailable" };
        if (hasPageChanged(current, getLocation())) return { ...call, status: "page_changed", page: getLocation().page };
        const receipt = { ...call, status: "ok" as const, page, output: { receipt: result.output ?? null, draftReadBack } };
        const boundedReceipt = fitsJson(receipt, browserResultLimit) ? receipt : {
          ...receipt, output: {
            receipt: result.output ?? null,
            draftReadBack: { status: draftReadBack.status, valueOmitted: "action_output_too_large" },
          },
        };
        if (!parent || parent !== getRegistration() || !isParent(parent)) return boundedReceipt;
        const refreshed = readScope(parent, page, canMutate, call);
        const response = { ...call, ...refreshed, output: boundedReceipt.output };
        return fitsJson(response, browserResultLimit) ? response : boundedReceipt;
      }
      const latest = getLocation();
      if (callSignal.aborted) return { ...call, status: "unavailable" };
      if (!action.readOnly && result.status === "ok") followQuery = result.followQuery;
      const navigationChanged = hasPageChanged(current, latest);
      if (navigationChanged && (action.readOnly || !followNavigation(latest))) {
        return { ...call, status: "page_changed", page: latest.page };
      }
      if (!navigationChanged && (registration.signal.aborted || (action.readOnly && registration !== getRegistration()))) {
        return { ...call, status: "page_changed", page: latest.page, output: { reason: "action_scope_changed" } };
      }
      if (action.readOnly && followQuery !== undefined) return { ...call, ...navigationPending };
      const response = {
        status: result.status,
        output: "output" in result ? result.output : undefined,
        ...("outcome" in result && result.outcome ? { outcome: result.outcome } : {}),
        page: result.status === "unavailable" ? undefined : latest.page,
      };
      if (!fitsJson({ ...response, page: response.page ?? null }, browserResultLimit)) {
        if (action.readOnly) return { ...call, status: "unavailable", output: { reason: "action_output_too_large" } };
        return { ...call, ...response, output: { reason: "action_output_too_large" } };
      }
      return { ...call, ...response };
    } catch {
      if (current.signal.aborted || registration.signal.aborted) return { ...call, status: "page_changed", page: getLocation().page };
      return { ...call, status: actionSignal.aborted ? "unavailable" : "failed" };
    } finally {
      if (!action.readOnly) mutating = false;
      releaseMutation?.();
    }
  }
  return Object.assign(handleTool, {
    readPageOrSelection(request: AssistantBrowserToolRequest, readSelection: Parameters<typeof readAssistantBrowserTool>[3]) {
      const current = getLocation();
      if (hasPageChanged(activeLocation, current)) followNavigation(current);
      if (signal.aborted || (request.expiresAt !== undefined && request.expiresAt <= Date.now()) ||
          (followQuery !== undefined && !hasPageChanged(activeLocation, current))) {
        return { callId: request.callId, kind: request.name, status: "unavailable" } as const;
      }
      return readAssistantBrowserTool(request, activeLocation, current, readSelection);
    },
    getVerifiedLocation() {
      if (!verifyOnly) followNavigation(getLocation());
      return verifyOnly ? activeLocation : undefined;
    },
  });
}
