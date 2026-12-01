import { defineAppFormRegistration } from "@admin/common/form/registry";
import { lazyFormControl } from "@admin/common/form/lazy-control";

export const installFormControls = defineAppFormRegistration({
  key: "install",
  controls: {
    "install-setup": lazyFormControl(
      async () => (await import("./components/install-setup-control")).InstallSetupControl,
    ),
  },
});
