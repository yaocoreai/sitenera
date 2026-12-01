# Chat form notification emails

Open **Email Notifications** in the chat settings at `/cms/chat`. Notifications are disabled by default. Enable them and enter the recipient address to receive the results of successful live chat form submissions.

Enable **Use custom template** to edit the subject, plain-text body, and HTML body. Each field has inline syntax help and examples.

| Variable | Output | Supported fields |
| --- | --- | --- |
| `{{reference}}` | Persistent submission ID shown in the submissions list | Subject, text, HTML |
| `{{fields}}` | All submitted labels and answers. Include this in the plain-text body and in any supplied HTML body. | Text, HTML |
| `{{fields.1}}` through `{{fields.12}}` | Submitted answer at that position, or an empty value if missing | Subject, text, HTML |

Use positional variables only when the relevant forms place the same information at that position. Labels can vary by locale. Prefer `{{fields}}` for templates shared by multiple forms.

Example subject: `New inquiry {{reference}}`.

```text
Submission: {{reference}}

{{fields}}
```

```html
<p>Submission: {{reference}}</p>
<p>{{fields}}</p>
```

Use HTML variables in text positions. The server escapes submitted values and converts line breaks for HTML. When the HTML body is empty, it generates escaped HTML from the text body. The default template includes the submission ID and all answers.

The service persists results before requesting delivery. Theme previews and repeated submissions do not send a new email. A delivery failure leaves the submission available in the admin.

## Code entry points

- `apps/admin/src/features/chat/components/chat-form-email-form.tsx` edits notification settings.
- `packages/service/features/chat/settings.ts` validates and saves templates.
- `packages/service/features/chat/service.ts` stores submissions, renders notification bodies, and requests delivery.
