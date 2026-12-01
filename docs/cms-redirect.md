# CMS Path Redirects

## Description

`cms-redirect` manages internal path redirects with Admin list, create, update, and delete operations. Public-page resolution checks active redirects before ordinary pages; see [CMS Payload](cms-payload.md).

## How It Works

Records are stored in `cms_route_redirects`, scoped to a particular host or all hosts. A source path must be unique within its scope; host-specific records take precedence over hostless records. Creation and updates save `active` status. Supported status codes are 301 and 302, with 302 as the creation default. The internal `resolve` operation is not exposed as an HTTP route and does not itself filter by status.

Source and target are internal paths and have slashes normalized on save. Admin editing requires each path to start with /, such as / or /aaa. The target may have a valid fragment; the source may not, and neither may contain a query string. Saving checks redirect chains within the same host scope and rejects loops and overly long chains. Updates and deletes use `expectedRevision` for concurrency checks.

## Usage

Management routes under `/_/admin/cms-redirect/` provide `list`, `create`, `update`, and `delete`; see routes and validators for methods and fields.

## Notes

An unchanged source path on update is not required to meet current character rules again, allowing existing paths to remain resolvable. New paths must pass validation.

## Entry Points

- `packages/service/features/cms/redirect/service.ts`: path normalization, redirect chains, and reads and writes.
- `packages/service/features/cms/redirect/validator.ts`, `route.ts`: management requests and routes.
- `packages/service/features/cms/tables.ts`: redirect table definition.
- `apps/admin/src/features/cms/redirects`: Admin management UI.
