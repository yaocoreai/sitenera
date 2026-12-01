import { defineAppFormRegistration } from "@admin/common/form/registry";
import { GuestAccountControl } from "./components/guest-account-control";

export { GuestAccountControl };
export type { GuestAccountSelection } from "./components/guest-account-selector-sheet";

export const guestFormControls = defineAppFormRegistration({
  key: "guest",
  controls: { "guest-account": GuestAccountControl },
});
