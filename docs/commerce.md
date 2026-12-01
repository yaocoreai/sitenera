# Commerce

Service currently registers no product catalog, cart, inventory, or commerce order module. The independent [payment service](service-payment.md) provides checkout, charges, refunds, and subscriptions; it is not a commerce order or fulfillment system.

The CMS [Merchant product feed](cms-merchant.md) generates product data from page modules and templates for public delivery. It does not manage commerce inventory or orders either.

## Entry Points

- `packages/service/app/route-modules.ts`: registered Service route modules.
- `packages/service/app/payment.ts`: payment driver registration.
- `packages/service/features/cms/merchant`: Merchant feed templates and generation.
