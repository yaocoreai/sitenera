export const cmsPlainControlNames = {
  color: "color-picker",
  date: "date-picker",
  time: "time-picker",
  datetime: "datetime-picker",
  html: "cms-html",
  markdown: "cms-markdown",
  rich: "cms-richtext",
  json: "cms-json",
  price: "cms-price",
  point: "cms-point",
  points: "cms-points",
} as const;

export type CmsPlainControlType = keyof typeof cmsPlainControlNames;
