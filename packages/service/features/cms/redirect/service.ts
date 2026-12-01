import { writeStaticOverrideMutation } from "../page/static-override-work.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import { isCmsRedirectStatusCode, type CmsRedirectStatusCode } from "@service/features/cms/contract/redirect-status.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import { isDomainHost, normalizeDomainHost } from "../domain-host.ts";
import { hasHeaderBreak, isLiteralPublicPath, isSameSitePath } from "../public-path.ts";
import {
  CmsConflictError,
  CmsNotFoundError,
  CmsValidationError,
  integer,
  text,
  uuid,
} from "../shared.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { requireOperationalOwner, requireOperationalSite } from "../site/lifecycle.ts";

type Row = Readonly<{
  id: string;
  host: string | null;
  from_path: string;
  to_path: string;
  status_code: CmsRedirectStatusCode;
  remark: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

type NormalizedRedirect = Readonly<{
  host: string | null;
  fromPath: string;
  toPath: string;
  statusCode: CmsRedirectStatusCode;
  remark: string | null;
}>;

const fromPathMax = 686;
const toPathMax = 2_048;

export function createCmsRedirectService(database: Database, staticPaths?: ReadonlySet<string>) {
  return {
    async list(
      siteIdInput: string | undefined,
      input: Readonly<{
        offset: number;
        limit: number;
        host?: string;
        fromPath?: string;
      }>,
    ) {
      await requireOperationalSite(database, siteIdInput);
      const predicates: string[] = [];
      const values: unknown[] = [];
      if (input.host) {
        predicates.push("host=?");
        values.push(host(input.host));
      }
      if (input.fromPath) {
        predicates.push("from_path=?");
        values.push(path(input.fromPath, fromPathMax));
      }
      const where = predicates.length ? `where ${predicates.join(" and ")}` : "";
      const db = orm(database);
      const [rows, count] = await Promise.all([
        db
          .table(fromExpression(`cms_route_redirects ${where}`))
          .selectRaw("*")
          .orderByRaw("from_path, id")
          .limitRaw("?")
          .offsetRaw("?")
          .statement(...values, input.limit, input.offset)
          .all<Row>(),
        db
          .table(fromExpression(`cms_route_redirects ${where}`))
          .selectRaw("count(*) count")
          .statement(...values)
          .first<{ count: number }>(),
      ]);
      return { items: rows.results.map(map), total: Number(count?.count ?? 0) };
    },
    async get(idInput: string) {
      const db = orm(database);
      const row = await db
        .table("cms_route_redirects")
        .where("id", uuid(idInput, "redirectId"))
        .first<Row>();
      return row ? map(row) : undefined;
    },
    async create(siteIdInput: string | undefined, input: Record<string, unknown>) {
      await requireOperationalSite(database, siteIdInput);
      const value = normalize(input);
      await ensureUnique(database, value);
      await ensureNoLoop(database, value);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      let work;
      try {
        const db = orm(database);
        const statement = db
          .table("cms_route_redirects")
          .insert({
            id,
            host: value.host,
            from_path: value.fromPath,
            to_path: value.toPath,
            status_code: value.statusCode,
            remark: value.remark,
            status: "active",
            revision: 1,
            created_at: now,
            updated_at: now,
          })
          .statement();
        work = (await writeStaticOverrideMutation(database, statement, staticPaths, "redirects", [{ path: value.fromPath, host: value.host }])).staticOverrideWork;
      } catch (error) {
        if (isDatabaseConstraintError(error, "unique")) {
          throw new CmsConflictError("CMS route redirect already exists in the same scope");
        }
        throw error;
      }
      return { ...required(await this.get(id), "CMS redirect create result is missing"), ...(work ? { staticOverrideWork: work } : {}) };
    },
    async update(idInput: string, input: Record<string, unknown>) {
      const id = uuid(idInput, "redirectId");
      const db = orm(database);
      const current = await db.table("cms_route_redirects").where("id", id)
        .first<Row>();
      if (!current) throw new CmsNotFoundError("CMS route redirect not found");
      await requireOperationalSite(database);
      const expected = revision(input.expectedRevision);
      if (expected !== Number(current.revision)) {
        throw new CmsConflictError("CMS route redirect revision conflict");
      }
      const value = normalize(
        {
          host: input.host === undefined ? current.host : input.host,
          fromPath: input.fromPath ?? current.from_path,
          toPath: input.toPath ?? current.to_path,
          statusCode: input.statusCode ?? current.status_code,
          remark: input.remark === undefined ? current.remark : input.remark,
        },
        { fromPath: current.from_path, toPath: current.to_path },
      );
      await ensureUnique(database, value, id);
      await ensureNoLoop(database, value, id);
      let result;
      let work;
      try {
        const db = orm(database);
        const statement = db
          .table("cms_route_redirects")
          .where("id", id)
          .where("revision", expected)
          .update({
            host: value.host,
            from_path: value.fromPath,
            to_path: value.toPath,
            status_code: value.statusCode,
            remark: value.remark,
            status: "active",
            revision: increment("revision", 1),
            updated_at: new Date().toISOString(),
          })
          .statement();
        ({ result, staticOverrideWork: work } = await writeStaticOverrideMutation(database, statement, staticPaths, "redirects",
          [{ path: current.from_path, host: current.host }, { path: value.fromPath, host: value.host }]));
      } catch (error) {
        if (isDatabaseConstraintError(error, "unique")) {
          throw new CmsConflictError("CMS route redirect already exists in the same scope");
        }
        throw error;
      }
      if (!result.rowsWritten) {
        throw new CmsConflictError("CMS route redirect revision conflict");
      }
      return { ...required(await this.get(id), "CMS redirect update result is missing"), ...(work ? { staticOverrideWork: work } : {}) };
    },
    async delete(idInput: string, expectedInput: unknown) {
      const id = uuid(idInput, "redirectId");
      const expected = revision(expectedInput);
      const db = orm(database);
      const current = await db.table("cms_route_redirects").select("id", "from_path", "host").where("id", id)
        .first<Pick<Row, "id" | "from_path" | "host">>();
      if (!current) throw new CmsNotFoundError("CMS route redirect not found");
      await requireOperationalOwner(database, "cms_route_redirects", id);
      const statement = db
        .table("cms_route_redirects")
        .where("id", id)
        .where("revision", expected)
        .delete()
        .statement();
      const { result, staticOverrideWork } = await writeStaticOverrideMutation(database, statement, staticPaths, "redirects", [{ path: current.from_path, host: current.host }]);
      if (!result.rowsWritten) {
        const db = orm(database);
        const remaining = await db.table("cms_route_redirects").select("id").where("id", id)
          .first();
        if (remaining) throw new CmsConflictError("CMS route redirect revision conflict");
        throw new CmsNotFoundError("CMS route redirect not found");
      }
      return { id, deleted: true as const, ...(staticOverrideWork ? { staticOverrideWork } : {}) };
    },
    async resolve(siteIdInput: string | undefined, fromPathInput: unknown, hostInput?: unknown) {
      await requireOperationalSite(database, siteIdInput);
      const fromPath = path(fromPathInput, fromPathMax);
      const normalizedHost = optionalHost(hostInput);
      const db = orm(database);
      const row = await db
        .table("cms_route_redirects")
        .where(
          expr.all(
            expr.eq(expr.col("from_path"), fromPath),
            expr.any(expr.isNull(expr.col("host")), expr.eq(expr.col("host"), normalizedHost)),
          ),
        )
        .orderByExpression(
          expr.choose(expr.not(expr.isNull(expr.col("host"))), expr.number(0), expr.number(1)),
        )
        .limit(1)
        .first<Row>();
      return row ? map(row) : undefined;
    },
  };
}

function normalize(
  input: Record<string, unknown>,
  retainedPaths?: { fromPath: string; toPath: string },
): NormalizedRedirect {
  const fromPath = routePath(input.fromPath, fromPathMax, retainedPaths?.fromPath, false);
  const toPath = routePath(input.toPath, toPathMax, retainedPaths?.toPath, true);
  if (fromPath === toPath) {
    throw new CmsValidationError("Route redirect fromPath and toPath cannot be the same");
  }
  const statusCode = input.statusCode ?? 302;
  if (!isCmsRedirectStatusCode(statusCode)) {
    throw new CmsValidationError("Invalid redirect statusCode");
  }
  return {
    host: optionalHost(input.host),
    fromPath,
    toPath,
    statusCode,
    remark: optionalText(input.remark, "remark", 500),
  };
}

async function ensureUnique(
  database: Database,
  value: NormalizedRedirect,
  exclude?: string,
) {
  const scoped = scope(value.host, value.fromPath, exclude);
  const db = orm(database);
  if (
    await db
      .table("cms_route_redirects")
      .selectRaw("id")
      .whereRaw(scoped.sql)
      .limitRaw("1")
      .statement(...scoped.values)
      .first()
  ) {
    throw new CmsConflictError("CMS route redirect already exists in the same scope");
  }
}

async function ensureNoLoop(
  database: Database,
  value: NormalizedRedirect,
  exclude?: string,
) {
  const visited = new Set([value.fromPath]);
  let next = value.toPath;
  for (let depth = 0; depth < 5; depth += 1) {
    if (visited.has(next)) throw new CmsConflictError("CMS route redirect loop detected");
    visited.add(next);
    const scoped = scope(value.host, next, exclude);
    const db = orm(database);
    const row = await db
      .table("cms_route_redirects")
      .selectRaw("to_path")
      .whereRaw(scoped.sql)
      .limitRaw("1")
      .statement(...scoped.values)
      .first<{ to_path: string }>();
    if (!row) return;
    next = row.to_path;
  }
  throw new CmsConflictError("CMS route redirect exceeds max redirect depth");
}

function scope(hostValue: string | null, fromPath: string, exclude?: string) {
  const predicates = ["from_path=?", hostValue ? "host=?" : "host is null"];
  const values: unknown[] = [fromPath, ...(hostValue ? [hostValue] : [])];
  if (exclude) {
    predicates.push("id<>?");
    values.push(exclude);
  }
  return { sql: predicates.join(" and "), values };
}

function routePath(value: unknown, max: number, retained: string | undefined, allowAnchor: boolean) {
  const result = path(value, max, allowAnchor);
  if (retained && result === retained) return result;
  if (!(allowAnchor ? isAnchorPath(result) : isLiteralPublicPath(result))) throw new CmsValidationError("Invalid route path");
  return result;
}

function path(value: unknown, max: number, allowAnchor = false) {
  if (typeof value !== "string") throw new CmsValidationError("Invalid route path");
  const trimmed = value.trim();
  if (!trimmed) throw new CmsValidationError("Invalid route path");
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const collapsed = withSlash.replace(/\/{2,}/g, "/");
  const result = collapsed === "/" ? collapsed : collapsed.replace(/\/+$/, "");
  if (result.includes("?") || (!allowAnchor && result.includes("#")) || result.length > max || hasHeaderBreak(result) || !isSameSitePath(result)) {
    throw new CmsValidationError("Invalid route path");
  }
  return result;
}

function isAnchorPath(value: string) {
  const hash = value.indexOf("#");
  if (hash < 0) return isLiteralPublicPath(value);
  if (hash !== value.lastIndexOf("#")) return false;
  const route = value.slice(0, hash);
  const fragment = value.slice(hash + 1);
  return isLiteralPublicPath(route) && /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(fragment);
}

function host(value: unknown) {
  if (typeof value !== "string") throw new CmsValidationError("Invalid host");
  const result = normalizeDomainHost(value.trim());
  if (!isDomainHost(result)) throw new CmsValidationError("Invalid host");
  return result;
}

function optionalHost(value: unknown) {
  return value === undefined || value === null || value === "" ? null : host(value);
}

function optionalText(value: unknown, name: string, max: number) {
  return value === undefined || value === null || value === "" ? null : text(value, name, max)!;
}

function revision(value: unknown) {
  return integer(value, "expectedRevision", 1);
}

function map(row: Row) {
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    host: row.host,
    fromPath: row.from_path,
    toPath: row.to_path,
    statusCode: row.status_code,
    remark: row.remark,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}
