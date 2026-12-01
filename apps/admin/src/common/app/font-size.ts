// apps/admin/src/index.html applies sm/lg/xl before the first paint. Keep that copy in step.
export const adminFontSizes = [
  { id: "sm", size: "14px" },
  { id: "md", size: "16px" },
  { id: "lg", size: "18px" },
  { id: "xl", size: "20px" },
] as const;

export type AdminFontSizeId = (typeof adminFontSizes)[number]["id"];

const storageKey = "sitenera-admin-font-size";

export function isAdminFontSizeId(value: unknown): value is AdminFontSizeId {
  return adminFontSizes.some((item) => item.id === value);
}

export function readAdminFontSize(): AdminFontSizeId {
  try {
    const value = localStorage.getItem(storageKey);
    if (isAdminFontSizeId(value)) return value;
  } catch {
    // Storage can be blocked. The console stays at the default size.
  }
  return "md";
}

export function applyAdminFontSize(id: AdminFontSizeId) {
  const size = adminFontSizes.find((item) => item.id === id)?.size ?? "16px";
  document.documentElement.style.fontSize = id === "md" ? "" : size;
  document.documentElement.dataset.fontSize = id;
}

export function writeAdminFontSize(id: AdminFontSizeId) {
  try {
    localStorage.setItem(storageKey, id);
  } catch {
    // The choice still applies for this visit.
  }
  applyAdminFontSize(id);
}

export function applyStoredAdminFontSize() {
  applyAdminFontSize(readAdminFontSize());
}
