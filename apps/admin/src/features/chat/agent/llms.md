# Visitor chat and support

Use `/cms/chat` for support settings. The activity, messages, conversations, and submissions views show activity, message settings, conversations, and visitor submissions respectively.

- Read the current settings before adjusting support policy, then verify in a public-site conversation. List or resolve message references and distinguish visitor-facing copy from conversation records.
- Locate conversations and timestamps through the list before reading details by conversation ID. Use the appropriate conversation or submission update operation and reread the record afterward.
- Conversations and submissions may contain visitor data. Scope deletions, remarks, and status changes to the relevant ID, then check related conversations and Admin filters. See [AI configuration](/llms/ai.txt) for support models and tools.

- Use **Email notifications** in chat settings for the site-wide form recipient and template. Custom templates have a subject, plain-text body, and HTML body. Open **Syntax**, **Examples**, or **Variables** beside each field. Use `{{reference}}` for the saved submission ID, `{{fields}}` in the plain-text body and any custom HTML body for all answers, and `{{fields.1}}` through `{{fields.12}}` for answers by form position. Omit the HTML body to generate it from plain text. Preview chat does not send email.
