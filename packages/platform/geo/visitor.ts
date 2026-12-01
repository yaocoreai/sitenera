import { applyConnectionIpHeader, stampConnectionIp } from "./connection.ts";
import { bindGeoRequest } from "./request.ts";

type VisitorGeo = Readonly<{ countryCode?: string; regionCode?: string; isEuCountry?: boolean }>;

type VisitorGeoApp = {
  geo(): Promise<{ resolve(context: never): Promise<VisitorGeo> }>;
};

export async function resolveRequestGeo(app: VisitorGeoApp, request: Request, clientAddress?: string): Promise<VisitorGeo> {
  const headers = applyConnectionIpHeader(new Headers(request.headers), stampConnectionIp(request, clientAddress));
  const cf = (request as Request & { cf?: Readonly<Record<string, unknown>> }).cf;
  const context = { app, headers, ...(cf === undefined ? {} : { cf }) };
  bindGeoRequest(context, request);
  return (await app.geo()).resolve(context as never);
}
