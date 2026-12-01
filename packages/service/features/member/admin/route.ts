import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  readMemberAccounts,
  readMemberActivityRoute,
  readMemberSessions,
  revokeMemberSessionRoute,
  setMemberStatusRoute,
} from "./controller.ts";

export default defineRouteModule("member", {
  routes: [
    defineRoute("GET admin.member.activity", { handler: readMemberActivityRoute }),
    defineRoute("GET admin.member.accounts", { handler: readMemberAccounts }),
    defineRoute("GET admin.member.sessions", { handler: readMemberSessions }),
    defineRoute("POST admin.member.revoke-session", { handler: revokeMemberSessionRoute }),
    defineRoute("PATCH admin.member.status", { handler: setMemberStatusRoute }),
  ],
});
