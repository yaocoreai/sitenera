import {
  databaseInjection,
  type BaseAppContext,
  type AppDatabase,
  type Database,
  type NamedDatabases,
  type ServicePlatform,
} from "../app/context.ts";

const openings = new WeakMap<
  ServicePlatform,
  Promise<{ database: Database; named: NamedDatabases }>
>();

export async function createDatabase(app: BaseAppContext): Promise<AppDatabase> {
  const injection = app[databaseInjection];
  if (injection?.database !== undefined) {
    const database = await unwrap(injection.database);
    const named = injection.databases !== undefined
      ? await unwrap(injection.databases)
      : emptyNamedDatabases();
    return retainOpenedDatabase(app, exposeNamed(database, named));
  }
  const opened = await openShared(app);
  const named = injection?.databases !== undefined ? await unwrap(injection.databases) : opened.named;
  return retainOpenedDatabase(
    app,
    exposeNamed(opened.database, named, injection?.databases !== undefined ? opened.named : undefined),
  );
}

function openShared(app: BaseAppContext) {
  const existing = openings.get(app.platform);
  if (existing) return existing;
  const pending = import("./open.ts")
    .then(({ openServiceDatabase }) =>
      openServiceDatabase(app.platform.deployment, app.platform.environment),
    )
    .catch((error: unknown) => {
      openings.delete(app.platform);
      throw error;
    });
  openings.set(app.platform, pending);
  return pending;
}

function exposeNamed(database: Database, named: NamedDatabases, alsoClose?: NamedDatabases): AppDatabase {
  const close = database.close?.bind(database);
  return Object.assign(database, {
    names: named.names,
    db: (name: string) => named.get(name),
    close: async () => {
      try {
        await close?.();
      } finally {
        try {
          await named.close();
        } finally {
          await alsoClose?.close();
        }
      }
    },
  });
}

async function unwrap<T>(source: T | (() => T | Promise<T>)): Promise<T> {
  const resolved = typeof source === "function" ? await (source as () => T | Promise<T>)() : source;
  if (resolved === null || resolved === undefined) {
    throw new TypeError("Database returned an empty value");
  }
  return resolved;
}

async function retainOpenedDatabase(app: BaseAppContext, database: AppDatabase) {
  if (app.platform.deployment === "workers") return database;
  const { retainProcessDatabase } = await import("@platform/database/process-lifetime.ts");
  retainProcessDatabase(database);
  return database;
}

function emptyNamedDatabases(): NamedDatabases {
  return {
    names: Object.freeze([]),
    get(name) {
      throw new Error(`Database is not configured: ${name}`);
    },
    async close() {},
  };
}
