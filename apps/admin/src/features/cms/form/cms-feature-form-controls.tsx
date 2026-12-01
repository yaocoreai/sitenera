import { lazyFormControl } from "@admin/common/form/lazy-control";
import { defineAppFormRegistration } from "@admin/common/form/registry";
import type { ComponentType } from "react";
import type { FormControlComponentProps } from "@admin/common/form/types";

export const templateSelectControls = defineAppFormRegistration({
  key: "template-select",
  controls: {
    "template-select": lazyFormControl(
      async () => (await import("../theme/components/template-select-control")).TemplateSelectField,
    ),
  },
});

export const documentInjectionControls = defineAppFormRegistration({
  key: "document-injection",
  controls: {
    "document-injection-snippets": lazyFormControl(async () => {
      const module = await import("../injections/components/document-injection-snippets-control");
      return module.DocumentInjectionSnippetsControl as ComponentType<FormControlComponentProps>;
    }),
  },
});

export const manifestContentControls = defineAppFormRegistration({
  key: "manifest-content",
  controls: {
    "manifest-content": lazyFormControl(async () => {
      const module = await import("../manifests/components/manifest-content-control");
      return module.ManifestContentControl as ComponentType<FormControlComponentProps>;
    }),
  },
});
