# Manage surveys, responses, and respondents

Use `/survey` and its settings, activity, respondents, and submissions pages for the corresponding workflows. A draft definition, its published version, one submission, and a respondent are separate records.

## Edit a survey in the Admin assistant

1. Discover the current site and page actions. Use `openCreate` for a new draft or `openEditor({ surveyId })` for a survey from the loaded list.
2. Inspect the active form. Switch between `basic`, `survey`, `submitter`, and `admin` with the tab tool, then discover the active form and its draft revision again. Form inspection and validation identify blockers across the draft by tab, including missing question labels and incomplete notification templates.
3. When the user asks to save, call the editor's `createSurvey` or `saveSurvey` action. It saves the entire survey draft, including edits in other tabs. Review `changedSections` before submitting. Publish and unpublish are separate business operations.
4. Read the operation receipt after a validation error, a tool interruption, or the editor closing after creation. Use the returned survey ID when verifying a saved survey.

## Review survey activity and submissions

- Read the draft and published definition separately when comparing it to a historical response. Verify the visitor-facing delivery behavior after publication or unpublication.
- Filter submissions by definition, time, or status and read details by submission ID. Moderation marks, notes, and deletion apply to the selected submission. Read it back after changes when applicable.
- Check the submission and attachment relationship before requesting a read URL. A URL applies to that file for its validity period. Keep the site and definition scope with activity and respondent statistics.
