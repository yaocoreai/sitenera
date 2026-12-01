/** Field keys the SEO head reads. A theme follows the contract by storing values under these keys. Keys a theme does not declare stay empty. */
export const seoContract = {
  site: {
    title: "title",
    description: "description",
    favicon: "seo_favicon",
    appleTouchIcon: "seo_apple_touch_icon",
    shareImage: "seo_share_image",
  },
  entry: {
    title: "title",
    description: "description",
    image: "image",
  },
} as const;
