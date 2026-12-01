import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import { issueChallenge, refreshChallenge, verifyChallenge } from "./controller.ts";

export default defineRouteModule("challenge", {
  routes: [
    defineRoute("POST public.challenge.issue", { handler: issueChallenge }),
    defineRoute("POST public.challenge.refresh", { handler: refreshChallenge }),
    defineRoute("POST public.challenge.verify", { handler: verifyChallenge }),
  ],
});
