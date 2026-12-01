export function entityTableExistsSql(module: "cms_modules" | "module" | "m" | "p" = "cms_modules") {
  return `exists (select 1 from sqlite_master t where t.type='table' and t.name='cms_entry_' || ${module}.key)`;
}
