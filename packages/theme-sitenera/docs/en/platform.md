---
title: Self-hosting and operational services
description: Understand how the public site, admin, theme, and business services fit together.
---

## Deploy the public site and admin independently

The public site serves pages and exposes Service APIs. The admin runs separately and manages content through those APIs. A replaceable theme uses layouts, templates, and sections to present the content. Before changing the visual design, verify existing entries and templates in a [draft theme](/en/docs/themes/).

Start production on a VPS with 2 vCPUs and 4 GB of RAM. Use Nginx in front of standalone Node or containers. Platform provides runtime-specific database, cache, storage, and background job capabilities, including drivers for existing Workers deployments. When moving between environments, verify the database, media, public hostname, admin connection, and job processing. See [deployment options](/en/docs/deployment/).

## Configure the services your site uses

| Capability | Admin entry | Check before launch |
| --- | --- | --- |
| Files and storage | Assets (`/cms/assets`), Storage (`/internal/storage`) | Upload a test file, open its expected public URL, and check access settings for private files |
| Email | `/internal/email` | Enable the provider, then trigger a real workflow and check delivery |
| Queues and schedules | `/internal/queue`, `/internal/schedule` | Check execution and errors, then verify a result such as a translation or warmed page |
| Payment building blocks | `/internal/payment/settings` | Verify checkout, refunds or subscriptions, and provider webhooks with a test account |

The payment service provides checkout, charges, refunds, and subscriptions. A store that needs a cart, inventory, orders, or fulfillment can integrate an application for those workflows. A CMS product catalog presents products and collects inquiries.

For authorized management integrations, see [Admin assistant and AI workflows](/en/docs/automation/).
