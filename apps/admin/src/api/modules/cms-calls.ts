import { requestService } from "../http/function";

export const cmsCalls = Object.freeze({
  file: Object.freeze({
    create: (input: any) => requestService<any>("POST", "admin/cms-file/create", input),
    delete: (input: any) => requestService<any>("DELETE", "admin/cms-file/delete", input),
    list: (input: any) => requestService<any>("GET", "admin/cms-file/list", input),
    resolve: (input: Readonly<{ siteId?: string; ids: readonly string[] }>) =>
      requestService<unknown>("POST", "admin/cms-file/resolve", input),
    update: (input: any) => requestService<any>("PATCH", "admin/cms-file/update", input),
  }),
  preview: Object.freeze({
    ticket: Object.freeze({
      issue: (input: any) => requestService<any>("POST", "admin/cms-theme/preview-ticket-issue", input),
    }),
  }),
  template: Object.freeze({
    create: (input: any) => requestService<any>("POST", "admin/cms-theme/template-create", input),
    delete: (input: any) => requestService<any>("DELETE", "admin/cms-theme/template-delete", input),
    list: (input: any) => requestService<any>("GET", "admin/cms-theme/template-list", input),
    read: (input: any) => requestService<any>("GET", "admin/cms-theme/template-read", input),
    update: (input: any) => requestService<any>("PATCH", "admin/cms-theme/template-update", input),
  }),
  theme: Object.freeze({
    validateBinding: (expression: string) => requestService<{ error: string | null }>("POST", "admin/cms-theme/binding-validate", { expression }),
    delete: (input: any) => requestService<any>("DELETE", "admin/cms-theme/delete", input),
    list: (input: any) => requestService<any>("GET", "admin/cms-theme/list", input),
    publish: (input: any) => requestService<any>("POST", "admin/cms-theme/publish", input),
    copy: (input: any) => requestService<any>("POST", "admin/cms-theme/copy", input),
    read: (input: any) => requestService<any>("GET", "admin/cms-theme/read", input),
    update: (input: any) => requestService<any>("PATCH", "admin/cms-theme/update", input),
    pageRead: (input: any) => requestService<any>("GET", "admin/cms-theme/page-read", input),
    pageUpdate: (input: any) => requestService<any>("PATCH", "admin/cms-theme/page-update", input),
    pageLocaleList: (input: { pageId: string }) => requestService<readonly { pageId: string; locale: string; revision: number }[]>("GET", "admin/cms-theme/page-locale-list", input),
    pageLocaleCreate: (input: { pageId: string; locale: string }) => requestService<{ pageId: string; locale: string; contentJson: string; revision: number }>("POST", "admin/cms-theme/page-locale-create", input),
    pageLocaleRead: (input: { pageId: string; locale: string }) => requestService<{ pageId: string; locale: string; contentJson: string; revision: number }>("GET", "admin/cms-theme/page-locale-read", input),
    pageLocaleSave: (input: { pageId: string; locale: string; expectedRevision: number; expectedTemplateKey?: string; contentJson: string }) => requestService<{ pageId: string; locale: string; contentJson: string; revision: number }>("PATCH", "admin/cms-theme/page-locale-save", input),
    pageLocaleDelete: (input: { pageId: string; locale: string; expectedRevision: number }) => requestService<{ pageId: string; locale: string; deleted: true }>("DELETE", "admin/cms-theme/page-locale-delete", input),
    "editor-ticket": Object.freeze({
      issue: (input: any) => requestService<any>("POST", "admin/cms-theme/editor-ticket-issue", input),
    }),
  }),
});
