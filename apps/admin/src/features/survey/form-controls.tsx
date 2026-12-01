import { defineAppFormRegistration } from "@admin/common/form/registry";
import { lazyFormControl } from "@admin/common/form/lazy-control";
import { clearAgentSelection } from "@admin/common/form/agent-values";
import { defineResourcePickerAdapter } from "@admin/common/agent/picker";
import type { ComponentType } from "react";
import type { FormControlComponentProps } from "@admin/common/form/types";
import { isCmsSurveyRef } from "./types/survey-ref";

export const surveyReferenceControls = defineAppFormRegistration({
  key: "survey",
  controls: {
    "cms-survey": {
      component: lazyFormControl(async () => {
        const module = await import("./components/survey-reference-control");
        return module.SurveyReferenceControl as ComponentType<FormControlComponentProps>;
      }),
      agent: defineResourcePickerAdapter("survey", "Choose a published survey or collection from this site, limited to the field's configured kind. Search by remark or key."),
      agentValue: clearAgentSelection("the survey selector"),
      agentCodec: {
        format: "json",
        description: "Stored survey reference or array of references. Use the survey selector to replace the selection.",
        async read(value) {
          return JSON.stringify(Array.isArray(value)
            ? value.map((item: unknown) => isCmsSurveyRef(item) ? item : null)
            : isCmsSurveyRef(value) ? value : null);
        },
      },
    },
  },
});

export const surveyFieldControls = defineAppFormRegistration({
  key: "survey-fields",
  controls: {
    "cms-survey-fields": lazyFormControl(async () => {
      const module = await import("./components/survey-field-control");
      return module.SurveyFieldsControl as ComponentType<FormControlComponentProps>;
    }),
  },
});
