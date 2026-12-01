import { cancel, confirm, isCancel, select, text } from "@clack/prompts";
import {
  actionChoices,
  actionLabel,
  confirmEndpointAccepted,
  confirmMode,
  endpointParts,
  maintenanceEndpointMenu,
  usageFor,
  type ConfirmMode,
  type DbAction,
  type CacheAction,
  type MaintenanceArgs,
  type MaintenanceEndpoint,
  type MaintenanceKind,
} from "./plan.ts";

export class Cancelled extends Error {}

export type CompletedMaintenance = {
  action?: DbAction | CacheAction;
  endpoint: MaintenanceEndpoint;
  key?: string;
  endpointFromArgs: boolean;
  yes: boolean;
  confirm: ConfirmMode;
};

export async function completeMaintenanceArgs(input: {
  kind: MaintenanceKind;
  args: MaintenanceArgs;
  interactive: boolean;
}): Promise<CompletedMaintenance> {
  if (!input.interactive && (input.kind === "clean" || input.kind === "warm" ? !input.args.endpoint : !input.args.action || !input.args.endpoint)) {
    throw new Error(usageFor(input.kind));
  }
  if (input.kind === "clean" || input.kind === "warm") {
    const endpointFromArgs = input.args.endpoint !== undefined;
    const endpoint = input.args.endpoint ?? await chooseEndpoint();
    const { place } = endpointParts(endpoint);
    return {
      endpoint,
      endpointFromArgs,
      yes: input.args.yes,
      confirm: confirmMode({ kind: "clean", place, endpointFromArgs, yes: input.args.yes }),
    };
  }
  const action = input.args.action ?? await chooseAction(input.kind);
  const endpointFromArgs = input.args.endpoint !== undefined;
  const endpoint = input.args.endpoint ?? await chooseEndpoint();
  const key = await resolveKey(input.kind, action, input.args.key, input.interactive);
  const { place } = endpointParts(endpoint);
  const mode = confirmMode({
    kind: input.kind,
    action,
    place,
    endpointFromArgs,
    yes: input.args.yes,
  });
  return {
    action,
    endpoint,
    ...(key ? { key } : {}),
    endpointFromArgs,
    yes: input.args.yes,
    confirm: mode,
  };
}

export async function confirmMaintenance(input: {
  kind: MaintenanceKind;
  action?: DbAction | CacheAction;
  endpoint: MaintenanceEndpoint;
  mode: ConfirmMode;
  interactive: boolean;
}) {
  if (input.mode === "none") return;
  if (!input.interactive) throw new Error("Pass --yes to write");
  const label = input.kind === "clean" || input.kind === "warm" ? input.kind : actionLabel(input.kind, input.action!).toLowerCase();
  if (input.mode === "yes") {
    const acceptedWrite = await confirm({
      message: `Confirm ${label} on the target data?`,
      initialValue: false,
      active: "Write",
      inactive: "Cancel",
    });
    if (isCancel(acceptedWrite) || !acceptedWrite) cancelled();
    return;
  }
  const answer = await text({
    message: `Confirm ${label} on live data. Type the target endpoint`,
    placeholder: input.endpoint,
    validate(value) {
      if (!confirmEndpointAccepted(input.endpoint, value ?? "")) return `Type ${input.endpoint} in full`;
    },
  });
  if (isCancel(answer)) cancelled();
}

function cancelled(): never {
  cancel("Cancelled");
  throw new Cancelled();
}

async function chooseAction(kind: "db" | "cache") {
  return accepted(await select<DbAction | CacheAction>({
    message: kind === "db" ? "Database action" : "Cache action",
    options: actionChoices(kind),
  }));
}

async function chooseEndpoint() {
  const options = maintenanceEndpointMenu.flatMap((group) => group.choices.map((choice) => ({
    value: choice.endpoint,
    label: choice.label,
    hint: group.group,
  })));
  return accepted(await select<MaintenanceEndpoint>({ message: "Endpoint", options }));
}

async function resolveKey(
  kind: "db" | "cache",
  action: DbAction | CacheAction,
  key: string | undefined,
  interactive: boolean,
) {
  const baseline = kind === "db" && action.startsWith("rebaseline-");
  if (!baseline && !((kind === "cache" && action === "delete") || (kind === "db" && action === "exec"))) return undefined;
  const label = baseline ? "Baseline manifest file" : kind === "db" ? "Database command file" : "Cache key";
  if (key) return key;
  if (!interactive) throw new Error(`${label} is required`);
  const answer = await text({
    message: label,
    validate(value) {
      if (!value?.trim()) return `${label} is required`;
    },
  });
  if (isCancel(answer)) cancelled();
  return answer.trim();
}

function accepted<T>(value: T): Exclude<T, symbol>;
function accepted(value: unknown) {
  if (typeof value === "symbol") cancelled();
  return value;
}
