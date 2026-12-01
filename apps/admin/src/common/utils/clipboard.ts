import { msg } from "@admin/common/i18n";
export function copyTextToClipboard(value: string, container = document.body): Promise<void> {
  if (copyWithCommand(value, container)) return Promise.resolve();
  if (!navigator.clipboard?.writeText) {
    return Promise.reject(new Error(msg("Clipboard write is unavailable")));
  }
  return navigator.clipboard.writeText(value).catch(() => {
    throw new Error(msg("Clipboard write is unavailable"));
  });
}

function copyWithCommand(value: string, container: HTMLElement) {
  const input = document.createElement("textarea");
  input.value = value;
  input.setAttribute("readonly", "");
  input.style.position = "fixed";
  input.style.top = "0";
  input.style.left = "0";
  input.style.width = "1px";
  input.style.height = "1px";
  input.style.padding = "0";
  input.style.border = "none";
  input.style.outline = "none";
  input.style.boxShadow = "none";
  input.style.background = "transparent";
  container.append(input);
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.clipboardData?.setData("text/plain", value);
  };
  document.addEventListener("copy", onCopy);
  try {
    input.focus();
    input.select();
    input.setSelectionRange(0, input.value.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy);
    input.remove();
  }
}

export async function readTextFromClipboard() {
  try {
    return await navigator.clipboard.readText();
  } catch {
    throw new Error(msg("Clipboard read is unavailable"));
  }
}
