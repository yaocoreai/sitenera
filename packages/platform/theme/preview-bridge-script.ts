export function previewBridgeScript(input: { revision: number; templateKey: string; targetType?: "template" | "theme"; activeSection?: string }) {
  const revision = JSON.stringify(input.revision);
  const templateKey = JSON.stringify(input.templateKey);
  const targetType = JSON.stringify(input.targetType ?? "template");
  const activeSection = JSON.stringify(input.activeSection ?? "");
  return `(function(){
const revision = ${revision};
const templateKey = ${templateKey};
const targetType = ${targetType};
const activeSection = ${activeSection};
  const notify = (message) => {
    if (window.parent !== window) window.parent.postMessage(message, "*");
  };
  const measure = () => ({
    width: Math.max(1, Math.ceil(document.documentElement.clientWidth)),
    height: Math.max(10, Math.ceil(document.documentElement.getBoundingClientRect().height)),
  });
  const report = (type) => notify({ type, version: 1, revision, ...measure() });
  let selectedSection = typeof activeSection === "string" ? activeSection : "";
  const markSection = (id) => {
    selectedSection = typeof id === "string" ? id : "";
    let match = null;
    document.querySelectorAll(".cms-preview-fixed-selected").forEach((element) => {
      element.classList.remove("cms-preview-fixed-selected");
    });
    document.querySelectorAll("[data-cms-section]").forEach((element) => {
      const selected = Boolean(selectedSection) && element.getAttribute("data-cms-section") === selectedSection;
      element.classList.toggle("cms-preview-section--selected", selected);
      if (!selected) return;
      match = element;
      element.querySelectorAll("*").forEach((node) => {
        if (!(node instanceof HTMLElement) || getComputedStyle(node).position !== "fixed") return;
        const box = node.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return;
        node.classList.add("cms-preview-fixed-selected");
      });
    });
    return match;
  };
  const revealSection = (section, instant = false) => {
    if (!section) return;
    const rect = section.getBoundingClientRect();
    if (rect.height <= 0) return;
    const padding = getComputedStyle(document.documentElement).scrollPaddingTop;
    const amount = parseFloat(padding) || 0;
    const inset = Math.max(16, padding.endsWith("%") ? amount * window.innerHeight / 100 : amount);
    if (rect.top >= inset && rect.top < window.innerHeight) return;
    window.scrollTo({
      top: Math.max(0, rect.top + window.scrollY - inset),
      behavior: instant || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };
  const selectSection = (id, reveal = false) => {
    const section = markSection(id);
    if (reveal) revealSection(section);
    notify({ type: "cms.preview.section.select", version: 1, revision, sectionId: id });
  };
  const linkedSection = (event, source) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return "";
    const link = source?.closest("a[href]");
    const target = link?.getAttribute("target");
    const href = link?.getAttribute("href") ?? "";
    if (target && target !== "_self" || !/^#[A-Za-z][A-Za-z0-9_-]*$/.test(href)) return "";
    const anchor = document.getElementById(href.slice(1));
    return anchor?.closest("[data-cms-section]")?.getAttribute("data-cms-section") ?? "";
  };
  let navigating = false;
  const ready = () => notify({
    type: "cms.preview.ready",
    version: 1,
    target: { type: targetType, key: templateKey },
    initialRevision: revision,
  });
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window.parent || !data || data.version !== 1) return;
    if (data.type === "cms.preview.connect") {
      ready();
      report("cms.preview.rendered");
      return;
    }
    if (data.type === "cms.preview.section.activate") {
      const section = markSection(data.sectionId);
      if (data.reveal === true) revealSection(section, true);
      return;
    }
    if (data.type === "cms.preview.scroll.read" && data.revision === revision && Number.isInteger(data.requestId)) {
      notify({
        type: "cms.preview.scroll.position",
        version: 1,
        revision,
        requestId: data.requestId,
        top: window.scrollY,
        left: window.scrollX,
      });
      return;
    }
    if (data.type === "cms.preview.scroll.restore" && data.revision === revision && Number.isFinite(data.top) && Number.isFinite(data.left)) {
      window.scrollTo({ top: data.top, left: data.left, behavior: "instant" });
      notify({ type: "cms.preview.scroll.restored", version: 1, revision });
      return;
    }
    if (navigating || data.type !== "cms.preview.update") return;
    if (!Number.isInteger(data.revision) || data.revision <= revision) return;
    if (!data.target || data.target.type !== targetType || data.target.key !== templateKey) return;
    navigating = true;
    const form = document.createElement("form");
    const input = document.createElement("input");
    form.hidden = true;
    form.method = "post";
    form.action = location.href;
    input.name = "preview";
    input.value = JSON.stringify(data);
    form.append(input);
    document.body.append(form);
    form.submit();
  });
  document.addEventListener("keydown", (event) => {
    if (targetType !== "template" || window.parent === window || event.defaultPrevented || event.isComposing ||
        !(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "z") return;
    const source = event.target instanceof Element ? event.target : null;
    if (source?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
    event.preventDefault();
    notify({ type: "cms.preview.history", version: 1, revision, direction: event.shiftKey ? "redo" : "undo" });
  });
  document.addEventListener("click", (event) => {
    const source = event.target instanceof Element ? event.target : null;
    if (source?.closest("[data-cms-preview-inert]")) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (source?.closest("[data-cms-preview-interactive]")) return;
    // Let the component handle same-page anchors first, since a form link can open a dialog.
    if (linkedSection(event, source)) return;
    const section = source?.closest("[data-cms-section]");
    if (section instanceof HTMLElement && section.getAttribute("data-cms-section")) {
      event.preventDefault();
      selectSection(section.getAttribute("data-cms-section"));
      return;
    }
    const slot = source?.closest("[data-cms-slot]");
    if (!(slot instanceof HTMLElement)) return;
    event.preventDefault();
    notify({
      type: "cms.preview.slot.select",
      version: 1,
      revision,
      templateKey: slot.getAttribute("data-cms-template") || templateKey,
      slot: slot.getAttribute("data-cms-slot") || "",
    });
  }, true);
  addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const source = event.target instanceof Element ? event.target : null;
    if (source?.closest("[data-cms-preview-interactive]")) return;
    const sectionId = linkedSection(event, source);
    if (!sectionId) return;
    event.preventDefault();
    selectSection(sectionId, true);
  });
  if (selectedSection) markSection(selectedSection);
  notify({ type: "cms.preview.connect", version: 1, target: { type: targetType, key: templateKey }, initialRevision: revision });
  // Notify the editor after parsing the response, without waiting for images or a new connection.
  if (revision >= 1) report("cms.preview.rendered");
  let syncFrame = 0;
  const syncSize = () => {
    if (syncFrame) return;
    syncFrame = requestAnimationFrame(() => {
      syncFrame = 0;
      report("cms.preview.resize");
    });
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(syncSize).observe(document.documentElement);
  document.fonts?.ready?.then(syncSize);
  addEventListener("load", () => {
    report("cms.preview.rendered");
    if (selectedSection) markSection(selectedSection);
    syncSize();
  });
})();`;
}

export function previewPageLengthScript() {
  return `(function(){
if (window.parent === window) return;
var layoutHeight = 0;
var length = 0;
var expanded = false;
var post = function (height) {
  window.parent.postMessage({ type: "cms.preview.page-length", version: 1, height: height }, "*");
};
var measure = function () {
  return Math.max(10, Math.ceil(Math.max(
    document.documentElement ? document.documentElement.scrollHeight : 0,
    document.body ? document.body.scrollHeight : 0,
  )));
};
var pin = function () {
  var viewport = window.innerHeight || 0;
  if (!viewport || !document.body) return;
  var nodes = document.body.querySelectorAll("*");
  for (var index = 0; index < nodes.length; index += 1) {
    var node = nodes[index];
    if (!node || !node.getBoundingClientRect) continue;
    var height = node.getBoundingClientRect().height;
    if (height < viewport * 0.8 || height > viewport * 1.02) continue;
    var pixels = Math.round(height) + "px";
    node.style.setProperty("height", pixels, "important");
    node.style.setProperty("min-height", pixels, "important");
    node.style.setProperty("max-height", pixels, "important");
  }
};
var report = function () {
  if (!layoutHeight) layoutHeight = window.innerHeight || 0;
  if (expanded || document.readyState !== "complete") return;
  if (layoutHeight && window.innerHeight > layoutHeight + 8) {
    expanded = true;
    return;
  }
  pin();
  var next = measure();
  if (Math.abs(next - length) < 2) return;
  length = next;
  post(length);
};
if (typeof ResizeObserver === "function") new ResizeObserver(report).observe(document.documentElement);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(report);
if (document.readyState === "complete") report();
else addEventListener("load", report);
})();`;
}

export function previewShellDocument(templateKey: string, targetType: "template" | "theme" = "template") {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Preview</title></head><body><script>${previewBridgeScript({ revision: 0, templateKey, targetType })}</script></body></html>`;
}
