export const MAINTENANCE_PLACES = ["local", "direct", "remote"] as const;
export const MAINTENANCE_TARGETS = ["standalone", "container", "cloudflare"] as const;
export const MAINTENANCE_ENDPOINTS = [
  "local:standalone",
  "local:container",
  "local:cloudflare",
  "direct:standalone",
  "direct:container",
  "direct:cloudflare",
  "remote:standalone",
  "remote:container",
  "remote:cloudflare",
] as const;

export const DB_ACTIONS = ["migrate", "upgrade", "seed", "status", "doctor", "exec", "rebaseline-check", "rebaseline-apply", "rebaseline-reference"] as const;
export const CACHE_ACTIONS = ["delete", "clear"] as const;

export const DB_USAGE = `Usage: npm run db -- <migrate|upgrade|seed|status|doctor|exec> <endpoint> [--yes]

Upgrade (also npm run migrate -- <endpoint>) migrates the database and invalidates public CMS document caches.
Execute commands: npm run db -- exec <endpoint> <file> [--yes]
Prepare a baseline: npm run db -- rebaseline-prepare <new-output-directory>
Baseline adoption: npm run db -- <rebaseline-check|rebaseline-apply|rebaseline-reference> <endpoint> <manifest> [--yes]

Endpoints: ${MAINTENANCE_ENDPOINTS.join(", ")}
Omit arguments in a terminal to choose them. Non-interactive writes to local or remote require --yes.`;

export const CACHE_USAGE = `Usage: npm run cache -- <delete|clear> <endpoint> [key] [--yes]

delete requires one key. clear does not accept a key.
Endpoints: ${MAINTENANCE_ENDPOINTS.join(", ")}
Omit arguments in a terminal to choose them. Non-interactive writes to local or remote require --yes.`;

export const CLEAN_USAGE = `Usage: npm run clean -- <endpoint> [--yes]

local:standalone deletes the default sqlite, cache, duckdb, and s3 directories.
Every other endpoint clears that endpoint's cache.
Endpoints: ${MAINTENANCE_ENDPOINTS.join(", ")}
Omit the endpoint in a terminal to choose it. Non-interactive writes to local or remote require --yes.`;

export const WARM_USAGE = `Usage: npm run warm -- <endpoint> [--yes]

Rewrites permanent CMS payload cache keys from the database, then reads each published path to store references.
Endpoints: ${MAINTENANCE_ENDPOINTS.join(", ")}
Omit the endpoint in a terminal to choose it. Non-interactive writes to local or remote require --yes.`;

export type MaintenancePlace = (typeof MAINTENANCE_PLACES)[number];
export type MaintenanceTarget = (typeof MAINTENANCE_TARGETS)[number];
export type MaintenanceEndpoint = (typeof MAINTENANCE_ENDPOINTS)[number];
export type DbAction = (typeof DB_ACTIONS)[number];
export type CacheAction = (typeof CACHE_ACTIONS)[number];
export type MaintenanceKind = "db" | "cache" | "clean" | "warm";
export type ConfirmMode = "none" | "yes" | "endpoint";

export type MaintenanceArgs = {
  action?: DbAction | CacheAction;
  endpoint?: MaintenanceEndpoint;
  key?: string;
  yes: boolean;
};

export const maintenanceEndpointMenu = [
  {
    group: "Local sandbox",
    choices: [
      { endpoint: "local:standalone" as const, label: "Standalone sandbox" },
      { endpoint: "local:container" as const, label: "Container sandbox" },
      { endpoint: "local:cloudflare" as const, label: "Cloudflare sandbox" },
    ],
  },
  {
    group: "Direct connection",
    choices: [
      { endpoint: "direct:standalone" as const, label: "Standalone" },
      { endpoint: "direct:container" as const, label: "Container" },
      { endpoint: "direct:cloudflare" as const, label: "Cloudflare" },
    ],
  },
  {
    group: "Remote bridge",
    choices: [
      { endpoint: "remote:standalone" as const, label: "Standalone" },
      { endpoint: "remote:container" as const, label: "Container" },
      { endpoint: "remote:cloudflare" as const, label: "Cloudflare" },
    ],
  },
];

const dbActionLabels: Record<DbAction, string> = {
  migrate: "Migrate",
  upgrade: "Migrate and refresh public CMS caches",
  seed: "Seed",
  status: "Status",
  doctor: "Doctor",
  exec: "Execute database command file",
  "rebaseline-check": "Check baseline adoption",
  "rebaseline-apply": "Adopt consolidated baseline",
  "rebaseline-reference": "Record reference database schema",
};

const cacheActionLabels: Record<CacheAction, string> = {
  delete: "Delete",
  clear: "Clear",
};

export function usageFor(kind: MaintenanceKind) {
  if (kind === "db") return DB_USAGE;
  if (kind === "clean") return CLEAN_USAGE;
  if (kind === "warm") return WARM_USAGE;
  return CACHE_USAGE;
}

export function actionChoices(kind: MaintenanceKind) {
  if (kind === "clean" || kind === "warm") return [];
  if (kind === "db") {
    return DB_ACTIONS.map((action) => ({ value: action, label: dbActionLabels[action] }));
  }
  return CACHE_ACTIONS.map((action) => ({ value: action, label: cacheActionLabels[action] }));
}

export function actionLabel(kind: MaintenanceKind, action: DbAction | CacheAction) {
  if (kind === "db") return dbActionLabels[action as DbAction];
  return cacheActionLabels[action as CacheAction];
}

export function parseMaintenanceArgs(argv: readonly string[], kind: MaintenanceKind): MaintenanceArgs {
  const positionals: string[] = [];
  let yes = false;
  for (const arg of argv) {
    if (arg === "--yes") {
      yes = true;
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`Unknown argument: ${arg}`);
    positionals.push(arg);
  }
  if (kind === "clean" || kind === "warm") {
    if (positionals.length > 1) throw new Error(`Unknown argument: ${positionals[1]}`);
    const endpoint = positionals[0] ? parseEndpoint(positionals[0]) : undefined;
    return { ...(endpoint ? { endpoint } : {}), yes };
  }
  const action = positionals[0] ? parseAction(positionals[0], kind) : undefined;
  const endpoint = positionals[1] ? parseEndpoint(positionals[1]) : undefined;
  const key = readKey(kind, action, positionals.slice(2));
  return {
    ...(action ? { action } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(key ? { key } : {}),
    yes,
  };
}

export function parseEndpoint(value: string): MaintenanceEndpoint {
  if (!(MAINTENANCE_ENDPOINTS as readonly string[]).includes(value)) {
    throw new Error(`Endpoint must be one of ${MAINTENANCE_ENDPOINTS.join(", ")}`);
  }
  return value as MaintenanceEndpoint;
}

export function endpointParts(endpoint: MaintenanceEndpoint): { place: MaintenancePlace; target: MaintenanceTarget } {
  const [place, target] = endpoint.split(":") as [MaintenancePlace, MaintenanceTarget];
  return { place, target };
}

export function isWriteAction(kind: MaintenanceKind, action: DbAction | CacheAction) {
  if (kind === "db") return action === "migrate" || action === "upgrade" || action === "seed" || action === "exec" || action === "rebaseline-apply";
  return action === "delete" || action === "clear";
}

export function confirmMode(input: {
  kind: MaintenanceKind;
  action?: DbAction | CacheAction;
  place: MaintenancePlace;
  endpointFromArgs: boolean;
  yes: boolean;
}): ConfirmMode {
  if (input.kind === "clean" || input.kind === "warm") {
    if (input.yes) return "none";
    if (input.place === "remote") return "endpoint";
    if (input.place === "local") return "yes";
    return input.endpointFromArgs ? "none" : "yes";
  }
  if (input.yes || !input.action || !isWriteAction(input.kind, input.action)) return "none";
  if (input.place === "remote") return "endpoint";
  if (input.place === "local") return "yes";
  return input.endpointFromArgs ? "none" : "yes";
}

export function confirmEndpointAccepted(endpoint: MaintenanceEndpoint, answer: string) {
  return answer.trim() === endpoint;
}

function parseAction(value: string, kind: "db" | "cache"): DbAction | CacheAction {
  if (kind === "db") {
    if (!(DB_ACTIONS as readonly string[]).includes(value)) {
      throw new Error(`Database action must be one of ${DB_ACTIONS.join(", ")}`);
    }
    return value as DbAction;
  }
  if (!(CACHE_ACTIONS as readonly string[]).includes(value)) {
    throw new Error("Cache action must be delete or clear");
  }
  return value as CacheAction;
}

function readKey(kind: MaintenanceKind, action: DbAction | CacheAction | undefined, rest: readonly string[]) {
  if (kind === "db") {
    if (action === "exec" || action?.startsWith("rebaseline-")) {
      if (rest.length > 1) throw new Error("Database action accepts one file");
      return rest[0];
    }
    if (rest.length) throw new Error(`Unknown argument: ${rest[0]}`);
    return undefined;
  }
  if (action === "clear") {
    if (rest.length) throw new Error("Cache clear does not accept a key");
    return undefined;
  }
  if (action !== "delete") {
    if (rest.length) throw new Error(`Unknown argument: ${rest[0]}`);
    return undefined;
  }
  if (!rest.length) return undefined;
  const key = rest[0];
  if (!key?.trim()) throw new Error("Cache key is required");
  if (rest.length > 1) throw new Error("Cache delete accepts one key");
  return key;
}
