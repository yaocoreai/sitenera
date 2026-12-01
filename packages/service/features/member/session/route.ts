import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  createMemberSession,
  deleteMemberSession,
  listMemberSessions,
  readMemberSession,
  refreshMember,
  revokeMemberSession,
} from "./controller.ts";

export default defineRouteModule("member-session", {
  routes: [
    defineRoute("POST public.member-session.create", { handler: createMemberSession }),
    defineRoute("POST public.member-session.refresh", { handler: refreshMember }),
    defineRoute("GET member.member-session.read", { handler: readMemberSession }),
    defineRoute("DELETE member.member-session.delete", { handler: deleteMemberSession }),
    defineRoute("GET member.member-session.list", { handler: listMemberSessions }),
    defineRoute("POST member.member-session.revoke", { handler: revokeMemberSession }),
  ],
});
