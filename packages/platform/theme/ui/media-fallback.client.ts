import { placeholder, type PlaceholderName } from "./placeholder/index.ts";

const names = new Set<PlaceholderName>(["image", "video", "product", "avatar", "article", "collection"]);

function readDimension(value: string | null) {
  if (!value) return undefined;
  const dimension = Number(value);
  return Number.isInteger(dimension) && dimension > 0 ? dimension : undefined;
}

function placeholderName(value: string | null): PlaceholderName | undefined {
  return value && names.has(value as PlaceholderName) ? value as PlaceholderName : undefined;
}

async function replaceFailedMedia(element: HTMLImageElement | HTMLVideoElement) {
  const name = placeholderName(element.getAttribute("data-placeholder"));
  if (!name) return;
  element.removeAttribute("data-placeholder");
  const src = await placeholder(name, {
    width: readDimension(element.getAttribute("width")),
    height: readDimension(element.getAttribute("height")),
  });
  if (element instanceof HTMLImageElement) {
    element.src = src;
    return;
  }
  const image = document.createElement("img");
  image.src = src;
  image.alt = element.getAttribute("aria-label") ?? "";
  image.className = element.className;
  const width = element.getAttribute("width");
  const height = element.getAttribute("height");
  if (width) image.setAttribute("width", width);
  if (height) image.setAttribute("height", height);
  element.replaceWith(image);
}

function broken(element: Element) {
  if (element instanceof HTMLImageElement) return element.complete && element.naturalWidth === 0 && Boolean(element.getAttribute("data-placeholder"));
  if (element instanceof HTMLVideoElement) return element.error !== null && Boolean(element.getAttribute("data-placeholder"));
  return false;
}

export function mountMediaFallback() {
  const root = document.documentElement;
  if (root.dataset.cmsMediaFallback === "1") return;
  root.dataset.cmsMediaFallback = "1";
  document.addEventListener("error", (event) => {
    const target = event.target;
    if (target instanceof HTMLImageElement || target instanceof HTMLVideoElement) void replaceFailedMedia(target);
  }, true);
  for (const element of document.querySelectorAll<HTMLElement>("[data-placeholder]")) {
    if (broken(element)) void replaceFailedMedia(element as HTMLImageElement | HTMLVideoElement);
  }
}
