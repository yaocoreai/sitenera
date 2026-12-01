import {
  autocompleteMultiselect,
  cancel,
  confirm,
  intro,
  isCancel,
  log,
  multiselect,
  note,
  outro,
  select,
  spinner,
  text,
} from "@clack/prompts";
import { resolve } from "node:path";
import { stdin as input } from "node:process";
import { applicationDatabaseSchema } from "../../../../database/schema.ts";
import {
  SYNC_OPTIONS,
  SYNC_USAGE,
  type SyncDirection,
  type SyncEndpoint,
  type SyncEvent,
  type SyncMode,
  type SyncOption,
  confirmAccepted,
  copyTableNames,
  defaultSyncMode,
  localDatabaseCopyModes,
  endpointMenu,
  optionLabel,
  parseSyncArgs,
  parseTableSelection,
  retainTableOrder,
  syncDirection,
} from "./plan.ts";
import { log as report } from "@platform/log/index.ts";
import { formatSummary, prepareSync, withCleanup } from "./run.ts";

const root = resolve(import.meta.dirname, "../../../..");
let started = false;

class Cancelled extends Error {}
class Surfaced extends Error {}

const allTables = "*";

try {
  await runSync(process.argv.slice(2));
} catch (error) {
  if (error instanceof Cancelled || error instanceof Surfaced) {
    process.exitCode = 1;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    if (started) log.error(message);
    else report.error({ module: "sync", feature: "command", error });
    process.exitCode = 1;
  }
}

async function runSync(argv: readonly string[]) {
  const args = parseSyncArgs(argv);
  if (args.sourceEnv || args.targetEnv) {
    if (!args.sourceEnv || !args.targetEnv || args.source || args.target || args.only?.join(",") !== "database") {
      throw new Error("Local database copy requires --source-env, --target-env and --only database");
    }
    if (!args.yes) throw new Error("Pass --yes to write the local database");
    const { copyLocalFiles } = await import("./local-config.ts");
    const modes = localDatabaseCopyModes(args);
    await copyLocalFiles(process.cwd(), args.sourceEnv, args.targetEnv, args.tables, modes.structure, modes.data);
    return;
  }
  const interactive = input.isTTY === true;
  if ((!args.source || !args.target) && !interactive) throw new Error(SYNC_USAGE);
  if (interactive) {
    intro("Data sync");
    started = true;
  }

  const source = args.source ?? await chooseEndpoint("Sync source");
  const target = args.target ?? await chooseEndpoint("Sync target", source);
  const options = args.only ?? (interactive ? await chooseOptions() : [...SYNC_OPTIONS]);
  const fallbackMode = defaultSyncMode(target);
  const mode = args.mode ?? (interactive ? await chooseMode(fallbackMode) : fallbackMode);
  if (args.structure || args.data) {
    if (options.length !== 1 || options[0] !== "database" || syncDirection(source,target) !== "pull") throw new Error("Database copy requires a remote source, local target and --only database");
    if (args.mode && (args.structure || args.data)) throw new Error("Choose --mode or independent --structure and --data modes");
    if (!args.yes) {
      if (!interactive) throw new Error("Pass --yes to write");
      await confirmWrite("pull", target, mode);
    }
    const { copyDatabase } = await import("./copy.ts");
    await copyDatabase(root,source,target,args.tables,args.structure ?? (args.data ? undefined : "full"),args.data ?? (args.structure ? undefined : "full"));
    return;
  }
  const tables = await resolveTables(mode, options, args.tables, interactive);
  syncDirection(source, target);

  let aborted = false;
  const spin = interactive ? spinner({
    cancelMessage: "Cancelled",
    onCancel() {
      aborted = true;
    },
  }) : undefined;
  spin?.start("Reading both sides and preflighting");
  const session = await prepareSync({ root, source, target, options, mode, ...(tables ? { tables } : {}) }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (interactive) {
      spin?.error(message);
      throw new Surfaced();
    }
    throw error;
  });
  await withCleanup(async () => {
    if (aborted) throw new Cancelled();
    spin?.stop("Preflight complete");
    const summary = formatSummary(session.summary);
    if (interactive) note(summary, "Sync plan");
    else report.info({ module: "sync", feature: "plan", message: summary.replaceAll("\n", " | ") });
    if (!args.yes) {
      if (!interactive) throw new Error("Pass --yes to write the sync plan");
      await confirmWrite(session.summary.direction, target, mode);
    }
    await session.execute(interactive ? (event) => log.step(renderEvent(event)) : undefined);
    if (interactive) outro("Sync complete");
  }, () => session.close());
}

async function resolveTables(
  mode: SyncMode,
  options: readonly SyncOption[],
  requested: string | undefined,
  interactive: boolean,
) {
  const database = options.includes("database");
  if (!database) {
    if (requested) throw new Error("--tables is only available for database sync");
    return undefined;
  }
  const choices = copyTableNames(applicationDatabaseSchema);
  if (requested?.trim() === "all") return undefined;
  if (requested) return parseTableSelection(requested, choices);
  if (!interactive) return undefined;
  const picked = accepted(await autocompleteMultiselect<string>({
    message: mode === "full" ? "Tables to overwrite" : "Tables for the incremental write",
    placeholder: "Type a table name to search, Space to toggle",
    options: [
      { value: allTables, label: "All business tables", hint: `${choices.length} tables` },
      ...choices.map((name) => ({ value: name, label: name })),
    ],
    required: true,
    maxItems: 12,
  }));
  if (picked.includes(allTables)) return undefined;
  return retainTableOrder(picked, choices);
}

async function chooseMode(fallback: SyncMode) {
  return accepted(await select<SyncMode>({
    message: "Sync mode",
    initialValue: fallback,
    options: [
      { value: "incremental" as const, label: "Incremental", hint: fallback === "incremental" ? "Default · write missing or different rows and files" : "Write missing or different rows and files" },
      { value: "full" as const, label: "Full", hint: fallback === "full" ? "Default · overwrite source data and delete extras" : "Overwrite source data and delete extras" },
    ],
  }));
}

async function chooseEndpoint(message: string, exclude?: SyncEndpoint) {
  const options = endpointMenu.flatMap((group) => group.choices
    .filter((choice) => choice.endpoint !== exclude)
    .map((choice) => ({ value: choice.endpoint, label: choice.label, hint: group.group })));
  return accepted(await select<SyncEndpoint>({ message, options }));
}

async function chooseOptions() {
  const picked = accepted(await multiselect<(typeof SYNC_OPTIONS)[number]>({
    message: "Sync options",
    options: SYNC_OPTIONS.map((option) => ({ value: option, label: optionLabel(option) })),
    initialValues: [...SYNC_OPTIONS],
    required: true,
  }));
  return SYNC_OPTIONS.filter((option) => picked.includes(option));
}

async function confirmWrite(direction: SyncDirection, target: SyncEndpoint, mode: SyncMode) {
  const live = direction === "push" || direction === "remote";
  if (!live) {
    const acceptedWrite = await confirm({
      message: mode === "full" ? "Confirm a full write to the target data?" : "Confirm an incremental write to the target data?",
      initialValue: false,
      active: "Write",
      inactive: "Cancel",
    });
    if (isCancel(acceptedWrite) || !acceptedWrite) cancelled();
    return;
  }
  const answer = await text({
    message: mode === "full" ? "Confirm a full rewrite of live data. Type the target endpoint" : "Confirm an incremental write to live data. Type the target endpoint",
    placeholder: target,
    validate(value) {
      if (!confirmAccepted(direction, target, value ?? "")) return `Type ${target} in full`;
    },
  });
  if (isCancel(answer)) cancelled();
}

function renderEvent(event: SyncEvent) {
  switch (event.event) {
    case "sync_table":
      return `${event.table}  inserted ${event.inserted}, updated ${event.updated}, deleted ${event.deleted}`;
    case "sync_runtime_cleared":
      return `${event.table}  cleared ${event.deleted}`;
    case "sync_verified_table":
      return `${event.table}  verified ${event.rows} rows`;
    case "sync_verified_shared_files":
      return `Shared files  verified ${event.objects} objects`;
    case "sync_files":
      return `Files  ${event.copied}/${event.total}, deleted ${event.deleted}`;
  }
}

function accepted<T>(value: T): Exclude<T, symbol>;
function accepted(value: unknown) {
  if (typeof value === "symbol") cancelled();
  return value;
}

function cancelled(): never {
  cancel("Cancelled");
  throw new Cancelled();
}
