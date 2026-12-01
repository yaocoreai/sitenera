import type { Database, NamedDatabases } from "@platform/capability/contracts.ts";

export type { NamedDatabases };

const databaseNamePattern = /^[a-z][a-z0-9_]{0,62}$/;
const d1BindingPattern = /^DB_([A-Z][A-Z0-9_]*)$/;

type ClosableDatabase = Database & {
  close?: () => void | Promise<void>;
};

export type OpenedDatabases = Readonly<{
  database: Database;
  databases: NamedDatabases;
}>;

export function assertDatabaseName(name: string) {
  if (name === "default" || !databaseNamePattern.test(name)) {
    throw new Error(`Unsupported database name: ${name}`);
  }
}

export function databaseNameFromD1Binding(binding: string) {
  return d1BindingPattern.exec(binding)?.[1].toLowerCase();
}

export function createNamedDatabases(
  names: readonly string[],
  open: (name: string) => ClosableDatabase,
): NamedDatabases {
  const configured = new Set<string>();
  for (const name of names) {
    assertDatabaseName(name);
    if (configured.has(name)) throw new Error(`Duplicate database name: ${name}`);
    configured.add(name);
  }
  const ordered = Object.freeze([...configured].sort());
  const opened = new Map<string, ClosableDatabase>();
  let closed = false;
  return {
    names: ordered,
    get(name: string) {
      if (closed) throw new Error(`Database is closed: ${name}`);
      assertDatabaseName(name);
      if (!configured.has(name)) throw new Error(`Database is not configured: ${name}`);
      const existing = opened.get(name);
      if (existing) return existing;
      const database = open(name);
      if (closed) {
        void database.close?.();
        throw new Error(`Database is closed: ${name}`);
      }
      opened.set(name, database);
      return database;
    },
    drop(name: string) {
      opened.delete(name);
    },
    async close() {
      if (closed) return;
      closed = true;
      const closing = [...opened.values()];
      opened.clear();
      await Promise.all(closing.map((database) => database.close?.()));
    },
  };
}
