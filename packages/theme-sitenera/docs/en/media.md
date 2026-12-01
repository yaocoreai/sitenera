---
title: Assets, cover images, and downloads
description: Upload a news cover and an attachment, then verify their public delivery paths.
---

For your next announcement, prepare a cover that helps tell the story and a PDF that readers can download. This gives you one image reference and one file link to test. Confirm that both files are intended for public distribution.

## Upload once, then reference the asset

1. Open Assets in the admin (`/cms/assets`), select the storage source and directory, and upload the files. Confirm they appear in the asset list.
2. Give the cover an editor-friendly title and meaningful alternative text. The display title and alt text are separate fields. On a multilingual site, review the localized alt text as well.
3. Select the image in the article's cover field or a supported image section. Use an attachment field or link section provided by your theme to link the PDF.
4. Save and open the detail page as a visitor. Check that the image loads and the link downloads the expected file. Check cropping and long filenames on a phone.

Keep reusable files in the asset library so editors can reference them consistently. If you use an external file or media embed, choose the appropriate source and verify that visitors can actually access it.

## Choose an asset URL or a site file path

| Goal | Where to configure it |
| --- | --- |
| Use a cover or link to a file in an article | Reference the asset from the page or entry |
| Serve a document at a stable site URL | Map a public path to a file asset in Site Files (`/cms/files`) |
| Serve a file on a specific hostname | Assign a domain to the Site Files record. A domain-specific mapping takes precedence at the same path. |
| Inspect object storage and uploads | Use Storage (`/internal/storage`) to inspect instances and upload state |

For example, to keep `/press-kit.pdf` as a stable public address, upload the PDF and map that path in Site Files. After replacing the attachment, open the original path and verify the downloaded file.

## The admin can see a file, but visitors cannot

- **The upload did not finish**: Check whether the asset was created and inspect the upload session and storage. For direct browser uploads to R2, check whether the bucket allows the admin origin through CORS.
- **The public page has no asset**: Check the assigned reference, field binding, and active theme. Confirm that the page was published.
- **The public URL is unavailable**: Verify the asset's public delivery address and permissions. For a site file path, check the hostname and mapping as well.

Before removing an old file, verify that pages using it have the intended replacement. Spot-check an older article after replacing a shared asset.
