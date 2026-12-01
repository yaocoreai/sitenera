---
title: Publish your first page
description: Start with the Lite demo, open the real admin, and verify a page change as a visitor.
---

If this is your first time with Sitenera, try one small change. Set the homepage heading to “Welcome to our website,” then open the public page and find that heading. That takes you through editing, publishing, and verifying a visitor-facing result.

## Try the lightweight demo

Use Node.js 22.22.0 or later. If you have just found the project, clone it first:

```sh
git clone https://github.com/yaocoreai/sitenera.git
cd sitenera
npm install
npm run dev:demo
```

Open [localhost:4321](http://localhost:4321), follow the link to About, and return home. In the [section workbench](http://localhost:4321/_demo), see how the same introduction section can be used on both pages. The Lite demo uses mock content and needs no database. Continue below to save and publish a real change.

The default demo loads `packages/theme-lite`. For the full theme with mock data, run `THEME_DIR=theme npm run dev:demo` separately. Export the default Lite demo with `npm run build:demo`. The static files are written to `deploy/demo/`. To receive real forms, save content, or publish changes automatically, start the public site and Admin below.

## Start the public site and admin

From the same project directory, run:

```sh
npm run dev
```

| Address | What to use it for |
| --- | --- |
| [localhost:3000](http://localhost:3000) | See the website as a visitor |
| [localhost:3001](http://localhost:3001) | Sign in, edit pages, and publish |

The standalone development suite reads `.env.standalone` and optional `.env.standalone.local` and applies migrations to the configured local database. If a URL is unavailable, look at the first error in the terminal and check whether its port is already in use.

## Initialize your site

The first visit to the admin opens the installation wizard. Enter a site name, source language, currency, and public hostname. Enter only the hostname, such as `www.example.com`. Create the first administrator with a password of 8 to 256 characters that includes a letter and a digit. For an existing site, sign in.

If the wizard cannot load the theme, check that the public site is running, the admin points to its origin, and the public site has `THEME_KEY` configured. Once installed, you should be able to open the site settings or theme editor.

## Change a page and check it as a visitor

1. Select the homepage in the theme editor. Find its heading section and change the text to “Welcome to our website.”
2. Save from the Publish panel. If you are editing a draft theme, decide whether to publish the whole draft to the public site.
3. Open the public homepage in a different tab. Seeing the new heading confirms your first publish. If the text appears only in preview, check the active theme, URL, and locale before investigating caching.

Continue with [pages and content](/en/docs/content/) to build a news section. If you are delivering a client site, follow the [studio walkthrough](/en/docs/studio/).
