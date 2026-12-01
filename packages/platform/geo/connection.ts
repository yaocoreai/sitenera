import { isIpAddress } from "@platform/geo/geo.ts";

export const connectionIpSymbol = Symbol.for("sitenera.connectionIp");
export const connectionIpHeader = "x-sitenera-connection-ip";

export function stampConnectionIp(request: Request, address: string | undefined) {
  const ip = connectionIp(address);
  if (ip) Reflect.set(request, connectionIpSymbol, ip);
  else Reflect.deleteProperty(request, connectionIpSymbol);
  return request;
}

export function copyConnectionIp(from: Request, to: Request) {
  const ip = readStampedConnectionIp(from);
  if (ip) Reflect.set(to, connectionIpSymbol, ip);
  else Reflect.deleteProperty(to, connectionIpSymbol);
  return to;
}

export function readStampedConnectionIp(request: Request) {
  const value = Reflect.get(request, connectionIpSymbol);
  return connectionIp(typeof value === "string" ? value : undefined);
}

export function applyConnectionIpHeader(headers: Headers, request: Request) {
  headers.delete(connectionIpHeader);
  const ip = readStampedConnectionIp(request);
  if (ip) headers.set(connectionIpHeader, ip);
  return headers;
}

export function connectionIp(value: string | undefined) {
  if (!value) return undefined;
  let candidate = value.trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(candidate);
  if (mapped?.[1] && isIpAddress(mapped[1])) candidate = mapped[1];
  return isIpAddress(candidate) ? candidate : undefined;
}
