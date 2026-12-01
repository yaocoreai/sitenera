# CMS page performance

On a public page cache miss, Platform calls `public.cms-page.get` and hands the result to Theme for rendering. The browser also loads styles, fonts, and images. Measure the Payload endpoint, HTML response, and browser LCP separately. See [Public Payload](cms-payload.md) and [Theme architecture](architecture-theme.md).

## Local baselines across three environments

On November 20, 2026, all three builds used the same lightweight home page with a banner, heading, and image. The heading was the LCP element. Each browser result averages six navigations with the HTTP cache disabled and external requests blocked. Mobile emulation used 4x CPU slowdown, 40 ms latency, and 10 Mbps downstream. Each HTTP result averages 30 sequential requests measured through receipt of the response body.

| Environment | Desktop LCP | Mobile LCP | Mobile LCP bypassing HTML cache | Cached HTML | HTML bypassing cache | Payload JSON |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Standalone with SQLite | 46 ms | 275 ms | 279 ms | 1.8 ms | 4.9 ms | 2.5 ms |
| Container build with PostgreSQL and Redis | 39 ms | 281 ms | 282 ms | 1.7 ms | 15.2 ms | 7.5 ms |
| Local Workers with D1 and KV | 47 ms | 173 ms | 171 ms | 2.9 ms | 7.9 ms | 5.9 ms |

The container build ran Node on the host and PostgreSQL and Redis in Docker. FCP and LCP matched in each sample, with CLS at zero. The main blocking stylesheet transferred about 94 KB for the Node builds and 18 KB for local Workers. Bypassing the HTML cache changed average mobile LCP by roughly 1 to 4 ms. Initial stylesheet loading accounted for most of the observed wait.

## One production deployment

The site used a Cloudflare domain, Nginx, and a standalone container. A simulated first desktop visit scored **96** in Lighthouse. The report also showed passing desktop Core Web Vitals for real users over the prior 28 days.

| Metric | Single Lighthouse run | Real desktop users p75 |
| --- | ---: | ---: |
| FCP | 300 ms | 2,000 ms |
| LCP | 1,400 ms | 2,400 ms |
| CLS | 0.011 | 0 |
| INP | Unavailable | 55 ms |
| TBT | 50 ms | Unavailable |

The production LCP element was the hero carousel image. The run attributed roughly 10 ms to time to first byte, 640 ms before the image request, 340 ms to download, and 420 ms before paint. The image appeared in the initial HTML and Lighthouse suggested `fetchpriority="high"`. First-party `visitor-view` CSS transferred about 20.7 KiB, with a reported request duration of about 350 ms. No field TTFB was available for inferring typical production origin latency. For this sample, investigate the hero image request priority and first paint, and trace blocking styles back to Theme or Platform. The measurements did not identify the CMS Payload as the main bottleneck.

## Comparison with CMS and commerce platforms

The 2025 HTTP Archive desktop samples report median Lighthouse performance and real-user pass rates. An LCP pass uses a site's field p75 of 2,500 ms or lower. [Google metrics](https://developers.google.com/speed/docs/insights/v5/about), [HTTP Archive CMS](https://almanac.httparchive.org/en/2025/cms), [HTTP Archive ecommerce](https://almanac.httparchive.org/en/2025/ecommerce)

| Platform | Median desktop Lighthouse performance | Desktop LCP pass rate | Desktop Core Web Vitals pass rate |
| --- | ---: | ---: | ---: |
| Shopify | 71 | 92% | 76% |
| WordPress | 63 | Unavailable | Unavailable |
| WooCommerce | 61 | 45% | 33% |
| Magento | 60 | 59% | 36% |
| Wix eCommerce | 88 | 77% | 70% |

The single site's desktop run scored 25 points above the Shopify sample median, and its field LCP was about 100 ms below the good threshold. A single lab run, a platform median, and a site pass rate measure different things. They cannot establish platform speed ratios or rankings. Retest under fixed content, device, network, and cache conditions. Production mobile performance, listing and product detail pages, and concurrency require separate measurements. See [Service background performance](service-performance.md).
