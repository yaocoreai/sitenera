import { defineAppFormRegistration } from "@admin/common/form/registry";
import { MemberAccountControl } from "./components/member-account-control";

export { MemberAccountControl };
export type { MemberAccountSelection } from "./components/member-account-selector-sheet";

export const memberFormControls = defineAppFormRegistration({
  key: "member",
  controls: { "member-account": MemberAccountControl },
});
