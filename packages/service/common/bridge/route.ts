import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import { handleInternalBridge } from "./controller.ts";
import { rejectUnavailableBridge, verifyBridgeSignature } from "./middleware.ts";

export default defineRouteModule("bridge", {
  middlewares: [rejectUnavailableBridge, verifyBridgeSignature],
  routes: [
    defineRoute("POST internal.bridge.exec", { handler: handleInternalBridge }),
  ],
});
