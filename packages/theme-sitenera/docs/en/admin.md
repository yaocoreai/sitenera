---
title: Admin framework overview
description: Follow an editorial action through the workspace, its forms, and the management interface.
---

**Admin is the standalone editing application.** It implements pages, forms, and lists. Service handles business authorization, validation, and storage. For a new feature, identify whether it needs an editing page, a management operation, or an assistant action.

## Follow an edit from the sidebar to storage

An editor opens an article list, finds an entry, opens its form, and saves. Admin handles navigation, form feedback, and page data state. It submits the operation through a management endpoint. Service checks field values and access rules before saving. The public site reads the page data supplied by CMS.

| What you want to change | Where to start |
| --- | --- |
| How users reach a page and interact with its list | Admin page registration, navigation, and the data view |
| How editors see validation feedback | The form and its API call |
| How data and permission rules are enforced | The Service management route and business operation |
| How a tool can run an existing operation | The Admin assistant action or the management API, depending on the caller |

## Choose an interface for the caller

Run the action in Admin and record the input, result, and error feedback. Then decide whether to expose it as an assistant action or give an external program access through a management endpoint. Interactive sessions, assistant actions, and external credentials each follow the access and execution rules of their entry point. See [automation and assistant actions](/en/docs/automation/) and the [API reference](/en/docs/reference/).

For an Admin feature, continue with [pages, forms, and data views](/en/docs/admin-pages/). For an editorial workflow, start with [editing and publishing](/en/docs/editorial/).
