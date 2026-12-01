import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  changeMemberEmail,
  changeMemberPassword,
  readMemberProfile,
  requestMemberPassword,
  resetMemberPasswordRoute,
  updateMemberProfile,
} from "./controller.ts";

export default defineRouteModule("member-profile", {
  routes: [
    defineRoute("GET member.member-profile.read", { handler: readMemberProfile }),
    defineRoute("PATCH member.member-profile.update", { handler: updateMemberProfile }),
    defineRoute("POST member.member-profile.email", { handler: changeMemberEmail }),
    defineRoute("POST member.member-profile.password", { handler: changeMemberPassword }),
    defineRoute("POST public.member-profile.password-request", { handler: requestMemberPassword }),
    defineRoute("POST public.member-profile.password-reset", { handler: resetMemberPasswordRoute }),
  ],
});
