const draftValueAction = /^form\.[a-z0-9]+\.(?:setValues|setNestedValues|setControlValue)$/;

/** @param {unknown} action */
export function pageActionArgsLimit(action) {
  return typeof action === "string" && draftValueAction.test(action) ? 32_768 : 8_192;
}
