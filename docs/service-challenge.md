# Service Challenges

## Description

`app.challenge()` issues slider or email challenges and returns a short-lived one-time ticket after successful verification. Business code consumes tickets in process; public endpoints issue, refresh, and verify challenges.

## How It Works

Methods are `slider-only`, `slider`, and `email`. `issue` handles repeated requests by `operationId`, `refresh` replaces the challenge, `verify` checks an answer, `readTicket` reads an unconsumed ticket, and `consumeTicket` consumes it. Public endpoints allow only business scenes registered by the controller; in-process calls are not restricted to that public list.

Slider answers, email challenges, and tickets are stored in the database, with sensitive values handled by the [cryptography capability](service-crypto.md). Email challenges use private `email.account` configuration; a send failure releases that attempt's cooldown and retains the previous challenge. Slider images do not expose answer coordinates; too many incorrect answers lock the challenge.

Public issue and refresh requests use cache-based client-IP limits. The cache does not provide atomic increments, so concurrent requests can exceed a window's limit. See [Environment Variables](environment.md) for address sources and proxy trust.

## Usage

Public endpoints are `POST /_/public/challenge/issue`, `POST /_/public/challenge/refresh`, and `POST /_/public/challenge/verify`. Email issuance requires an email address; the controller and validator define public scenes and request fields.

## Entry Points

- `packages/service/common/challenge/service.ts`: issue, verification, and ticket consumption.
- `packages/service/common/challenge/controller.ts`, `route.ts`: public scenes and limits.
- `packages/service/common/challenge/tables.ts`: challenge and ticket storage.
- `packages/service/common/email`: email challenge delivery.
