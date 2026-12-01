const requestGeoCache = new WeakMap<object, Promise<unknown>>();
const requestGeoKey = Symbol.for("sitenera.geo.requestMemo");
const registry = globalThis as typeof globalThis & { [requestGeoKey]?: WeakMap<Request, Promise<unknown>> };
const requestGeoMemo = registry[requestGeoKey] ??= new WeakMap<Request, Promise<unknown>>();
const requestCarrier = Symbol.for("sitenera.geo.request");

export function bindGeoRequest(target: object, request: Request) {
  Reflect.set(target, requestCarrier, request);
}

export function copyRequestGeo(from: Request, to: Request) {
  const pending = requestGeoMemo.get(from);
  if (pending) requestGeoMemo.set(to, pending);
}

export function carriedRequest(reqCtx: object): Request | undefined {
  const request = Reflect.get(reqCtx, requestCarrier);
  return request instanceof Request ? request : undefined;
}

export function rememberRequestGeo(reqCtx: object, pending: Promise<unknown>) {
  requestGeoCache.set(reqCtx, pending);
  const request = carriedRequest(reqCtx);
  if (request) requestGeoMemo.set(request, pending);
}

export function rememberedRequestGeo(reqCtx: object): Promise<unknown> | undefined {
  const request = carriedRequest(reqCtx);
  const onRequest = request ? requestGeoMemo.get(request) : undefined;
  if (onRequest) return onRequest;
  return requestGeoCache.get(reqCtx);
}

export function forgetRequestGeo(reqCtx: object, pending: Promise<unknown>) {
  if (requestGeoCache.get(reqCtx) === pending) requestGeoCache.delete(reqCtx);
  const request = carriedRequest(reqCtx);
  if (request && requestGeoMemo.get(request) === pending) requestGeoMemo.delete(request);
}
