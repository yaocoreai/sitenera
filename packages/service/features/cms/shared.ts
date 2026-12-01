export class CmsNotFoundError extends Error {}
export class CmsConflictError extends Error {}
export class CmsValidationError extends Error {}
export class CmsPreconditionError extends Error {}
export class CmsInstalledResourceError extends CmsPreconditionError {}

export function uuid(value: unknown, field = 'id'): string { if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new CmsValidationError(`Invalid ${field}`); return value; }
export function text(value: unknown, field: string, max: number, optional = false): string | undefined { if (optional && (value === undefined || value === null || value === '')) return undefined; if (typeof value !== 'string') throw new CmsValidationError(`Invalid ${field}`); const result = value.trim(); if (!result || result.length > max) throw new CmsValidationError(`Invalid ${field}`); return result; }
export function integer(value: unknown, field: string, minimum?: number): number { if (!Number.isSafeInteger(value) || minimum !== undefined && Number(value) < minimum) throw new CmsValidationError(`Invalid ${field}`); return Number(value); }
export function status(value: unknown, fallback = 'active'): 'active' | 'inactive' { const result = value ?? fallback; if (result !== 'active' && result !== 'inactive') throw new CmsValidationError('Invalid status'); return result; }
export function boolean(value: unknown, fallback: boolean): boolean { if (value === undefined) return fallback; if (typeof value !== 'boolean') throw new CmsValidationError('Invalid boolean'); return value; }
export function jsonText(value: unknown, field: string, max = 400_000): string { const result = text(value, field, max)!; if (new TextEncoder().encode(result).byteLength > max) throw new CmsValidationError(`${field} exceeds ${max} UTF-8 bytes`); try { JSON.parse(result); } catch { throw new CmsValidationError(`Invalid ${field} JSON`); } return result; }
export function page(url: URL): Readonly<{ page: number; pageSize: number; offset: number }> { const page = readPage(url.searchParams.get('page'), 1); const pageSize = readPage(url.searchParams.get('pageSize'), 20, 100); return { page, pageSize, offset: (page - 1) * pageSize }; }
function readPage(value: string | null, fallback: number, max = Number.MAX_SAFE_INTEGER): number { if (!value) return fallback; const parsed = Number(value); if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) throw new CmsValidationError('Invalid pagination'); return parsed; }
