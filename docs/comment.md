# Comments

## Description

Comments are organized into threads for `cms.entry` and `cms.site` targets. The same object shares a thread across languages and pages. Visitors can post anonymously or as guests or members; administrators can manage or post on their behalf.

## How It Works

The target's owning context determines public visibility. When comment policy is enabled, the target is visible, and no thread exists, a public read creates a visible thread. Hidden threads are unavailable to visitors. Comments remain stored after a target is deleted or becomes invisible but are no longer returned publicly.

Policy inherits through global, target type, and thread levels and controls posting identities, replies, edits, and deletion. Disabling posting still permits reading; disabling replies still permits top-level comments. Anonymous posting uses a slider ticket and quota; guests and members use their sessions. Repeating a `requestId` with the same content returns the original comment without consuming the ticket or quota again.

Comments become public immediately, with no moderation queue. Hiding retains content and is reversible; deletion clears content and display name irreversibly. Both retain placeholders to preserve reply relationships. Admin `pending`, `useful`, and `spam` are management marks and do not change public visibility. Admin can post as anonymous, guest, or member; Admin bodies support rich text, while public posting and editing use plain text.

## Example

```astro
---
import CommentThread from "@platform/theme/comment/comment.astro";
---
<CommentThread targetType="cms.entry" targetId={entryId} preview={preview} />
```

Themes may implement their own UI using the contract in `packages/platform/theme/comment/session.ts`. Anonymous routes include `GET /_/public/comment/thread`, `GET /_/public/comment/list`, and `POST /_/public/comment/create`; guests and members use their corresponding audience routes.

## Notes

Comments are requested separately rather than stored in the page-document cache, allowing immediate reads after posting. Admin statistics aggregate comment records directly; thread policy is stored in configuration and can be updated with configuration version control.

## Entry Points

- `packages/service/features/comment/service.ts`, `route.ts`: threads, comments, policy, and routes.
- `packages/service/features/cms/comment-target.ts`: CMS target visibility and Admin projection.
- `packages/platform/theme/comment/session.ts`, `comment.astro`: theme call contract and example UI.
- `apps/admin/src/features/comment`: Admin comments, settings, and statistics pages.
