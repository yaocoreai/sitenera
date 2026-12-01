let pending: ReturnType<typeof importPublishedAppForm> | undefined;

function importPublishedAppForm() {
  return Promise.all([
    import("@admin/config/form"),
    import("@admin/features/cms/form/publish-app-form"),
  ]).then(([form, publisher]) => {
    publisher.publishAppForm(form.appForm);
    return form.appForm;
  });
}

export function loadAppForm() {
  pending ??= importPublishedAppForm();
  return pending;
}
