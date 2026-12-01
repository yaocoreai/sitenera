import { defineAppFormRegistration } from "@admin/common/form/registry";
import { lazyFormControl } from "@admin/common/form/lazy-control";

export const storageFormControls = defineAppFormRegistration({
  key: "storage",
  controls: {
    "file-selector": lazyFormControl(
      async () => (await import("./components/file-selector-control")).FormFileSelectorControl,
    ),
  },
});
