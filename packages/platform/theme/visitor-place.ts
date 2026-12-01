import { resolveRequestGeo } from "@platform/geo/visitor.ts";
import { readServiceHost } from "@platform/service/host.ts";
import { resolveServiceAppContext } from "../service/context-port.ts";
import { visitorPlaceFromGeo } from "./refs.ts";

export type { VisitorPlace } from "./refs.ts";

export async function resolveDocumentVisitor(request: Request, locals: unknown, clientAddress?: string) {
  const app = resolveServiceAppContext(readServiceHost(locals));
  const geo = await resolveRequestGeo(app, request, clientAddress);
  return { place: visitorPlaceFromGeo(geo), consentMode: app.configuration.documentConsentMode?.(geo) };
}
