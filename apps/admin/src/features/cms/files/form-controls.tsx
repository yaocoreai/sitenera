import { defineAppFormRegistration } from "@admin/common/form/registry";
import { lazyFormControl } from "@admin/common/form/lazy-control";
import type { ComponentType } from "react";
import type { FormControlComponentProps } from "@admin/common/form/types";

export const siteFileSelectorControls = defineAppFormRegistration({
  key: "site-file",
  controls: {
    "cms-site-file": lazyFormControl(async () => {
      const module = await import("./components/site-file-reference-control");
      return module.SiteFileReferenceControl as ComponentType<FormControlComponentProps>;
    }),
  },
});
