import type { AppContext } from "./context.ts";
import type { ServiceApplication } from "./application.ts";
import type { RouteSpecification } from "../route/definition.ts";
import {
  createHttpHandler,
  type CallOptions,
  type CallOutcome,
  type HttpOutcome,
} from "../route/http.ts";

export type { CallOptions, CallOutcome, HttpOutcome };

export type ServiceRuntime = Readonly<{
  handle(request: Request): Promise<HttpOutcome>;
  call(specification: RouteSpecification, options?: CallOptions): Promise<CallOutcome>;
}>;

export async function openServiceRuntime(
  application: ServiceApplication,
  app: AppContext<any>,
): Promise<ServiceRuntime> {
  const handler = createHttpHandler(application);
  return Object.freeze({
    handle: (request) => handler.handle(request, app),
    call: (specification, options) => handler.call(specification, app, options),
  });
}
