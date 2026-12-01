import { z } from "zod";
import { definePageAction, type PageAgent } from "@admin/common/agent/runtime";

export type SurveyDefinitionsState = {
  busy: boolean;
  editorOpen: boolean;
  surveyId?: string;
  openEditor: (surveyId?: string) => boolean;
};

export function agent(state: SurveyDefinitionsState): PageAgent {
  return {
    context: { editorOpen: state.editorOpen, surveyId: state.surveyId ?? null, busy: state.busy },
    actions: state.busy ? {} : {
      openCreate: definePageAction({
        interfaceOnly: true,
        description: "Open a new survey draft in the current site.",
        input: z.strictObject({}),
        run: () => ({ status: state.openEditor() ? "ok" : "unavailable" }),
      }),
      openEditor: definePageAction({
        interfaceOnly: true,
        description: "Open the editor for a survey definition in the loaded list.",
        input: z.strictObject({ surveyId: z.string().min(1).max(256) }),
        run: ({ surveyId }) => ({ status: state.openEditor(surveyId) ? "ok" : "unavailable" }),
      }),
    },
  };
}
