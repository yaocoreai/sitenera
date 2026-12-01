const definitions = [
  ["web-page", "Web page", "WebPage", ["name"], ["description", "primaryImageOfPage", "breadcrumb"]],
  ["article", "Article", "Article", ["headline", "image", "datePublished", "author"], ["dateModified", "publisher", "mainEntityOfPage"]],
  ["product", "Product", "Product", ["name", "image"], ["description", "sku", "brand", "offers", "review", "aggregateRating"]],
  ["organization", "Organization", "Organization", ["name", "url"], ["logo", "sameAs", "contactPoint"]],
  ["local-business", "Local business", "LocalBusiness", ["name", "address"], ["image", "telephone", "priceRange", "openingHoursSpecification", "geo"]],
  ["item-list", "Visible item list", "ItemList", ["itemListElement"], []],
  ["breadcrumb", "Breadcrumb", "BreadcrumbList", ["itemListElement"], []],
  ["faq", "FAQ", "FAQPage", ["mainEntity"], []],
  ["event", "Event", "Event", ["name", "startDate", "location"], ["endDate", "image", "offers", "performer", "eventStatus"]],
  ["job-posting", "Job posting", "JobPosting", ["title", "description", "datePosted", "hiringOrganization", "jobLocation"], ["validThrough", "employmentType", "baseSalary"]],
  ["recipe", "Recipe", "Recipe", ["name", "image"], ["author", "datePublished", "description", "prepTime", "cookTime", "recipeIngredient", "recipeInstructions"]],
  ["video", "Video", "VideoObject", ["name", "thumbnailUrl", "uploadDate"], ["description", "contentUrl", "embedUrl", "duration"]],
  ["audio", "Audio", "AudioObject", ["name", "contentUrl"], ["description", "uploadDate", "duration", "thumbnailUrl", "embedUrl"]],
  ["software-app", "Software app", "SoftwareApplication", ["name", "offers"], ["applicationCategory", "operatingSystem", "aggregateRating"]],
  ["course", "Course", "Course", ["name", "description", "provider"], ["offers", "hasCourseInstance"]],
  ["dataset", "Dataset", "Dataset", ["name", "description"], ["distribution", "creator", "license", "spatialCoverage", "temporalCoverage"]],
] as const;

export function defaultSiteSeoContent() {
  return {
    ...seoStarter("WebPage"),
    pagination: {
      title: "{{ pagination.heading }} · {{ pagination.number }}",
      description: "{{ pagination.heading }} · {{ pagination.number }} · {{ pagination.firstItemTitle }}",
    },
  };
}

function seoStarter(schemaType: string) {
  return {
    title: "{{ seo.fields.title | default: entry.fields.title | trim | truncate: 60 | append_site_title: site.fields.title }}",
    description: "{{ seo.fields.description | default: entry.fields.description | default: site.fields.description | plain_text | collapse_whitespace }}",
    keywords: "{{ seo.fields.keywords | keywords }}",
    robots: { robots: ["index", "follow", "max-image-preview:large", "max-snippet:-1", "max-video-preview:-1"] },
    canonical: "{{ route.canonical }}",
    openGraph: {
      type: schemaType === "Article" ? "article" : "website",
      url: "{{ route.canonical }}",
      images: [{
        url: "{{ seo.fields.image | default: entry.fields.image | default: site.fields.seo_share_image | image_url }}",
        alt: "{{ seo.fields.image | default: entry.fields.image | default: site.fields.seo_share_image | image_alt | default: site.fields.title }}",
        width: "{{ seo.fields.image | default: entry.fields.image | default: site.fields.seo_share_image | image_width }}",
        height: "{{ seo.fields.image | default: entry.fields.image | default: site.fields.seo_share_image | image_height }}",
      }],
    },
    twitter: {
      card: "summary_large_image",
      image: {
        url: "{{ seo.fields.image | default: entry.fields.image | default: site.fields.seo_share_image | image_url }}",
        alt: "{{ seo.fields.image | default: entry.fields.image | default: site.fields.seo_share_image | image_alt | default: site.fields.title }}",
      },
    },
    jsonLd: schemaType === "ItemList" ? ["{{ list.itemList }}"] : [{ "@context": "https://schema.org", "@type": schemaType }],
  };
}

export function getSeoProfiles() {
  return {
    version: "2026-08-01",
    profiles: definitions.map(([key, label, schemaType, requiredProperties, recommendedProperties]) => ({
      key,
      label,
      schemaType,
      description: `${label} structured data.`,
      requiredProperties,
      recommendedProperties,
      starter: seoStarter(schemaType),
    })),
    variables: [
      "site.id",
      "site.defaultLocale",
      "site.supportedLocales",
      "site.fields.*",
      "domain.id",
      "domain.host",
      "domain.defaultLocale",
      "module.id",
      "module.key",
      "module.name",
      "module.routePrefix",
      "module.fields.*",
      "entry.id",
      "entry.createdAt",
      "entry.fields.*",
      "parentEntry.id",
      "parentEntry.fields.*",
      "parentModule.id",
      "parentModule.key",
      "parentModule.name",
      "parentModule.routePrefix",
      "parentModule.fields.*",
      "page.id",
      "page.routePath",
      "page.templateKey",
      "seo.fields.title",
      "seo.fields.description",
      "seo.fields.image",
      "seo.fields.keywords",
      "list.itemList",
      "pagination.number",
      "pagination.heading",
      "pagination.firstItemTitle",
      "route.baseUrl",
      "route.path",
      "route.canonical",
      "locale.code",
      "locale.og",
      "seo.canonical",
      "seo.alternates",
    ],
  };
}
