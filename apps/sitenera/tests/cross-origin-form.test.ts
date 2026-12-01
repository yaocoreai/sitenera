import assert from "node:assert/strict";
import test from "node:test";
import { isForbiddenCrossOriginForm } from "@sitenera/cross-origin-form.ts";

const previewUrl = new URL("http://localhost:3000/_preview_?type=section&key=banner&ticket=valid");
const allowedOrigins = ["http://localhost:3001"];

test("allows an approved editor origin to submit a ticketed preview form", () => {
  const request = new Request(previewUrl, {
    method: "POST",
    headers: {
      origin: "http://localhost:3001",
      "sec-fetch-site": "same-site",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "preview=%7B%7D",
  });

  assert.equal(isForbiddenCrossOriginForm(request, previewUrl, allowedOrigins), false);
});

test("rejects an unapproved origin for the preview form", () => {
  const request = new Request(previewUrl, {
    method: "POST",
    headers: { origin: "https://attacker.example", "content-type": "application/x-www-form-urlencoded" },
    body: "preview=%7B%7D",
  });

  assert.equal(isForbiddenCrossOriginForm(request, previewUrl, allowedOrigins), true);
});

test("requires the preview ticket for the cross-origin exception", () => {
  const url = new URL("http://localhost:3000/_preview_?type=section&key=banner");
  const request = new Request(url, {
    method: "POST",
    headers: { origin: "http://localhost:3001", "content-type": "application/x-www-form-urlencoded" },
    body: "preview=%7B%7D",
  });

  assert.equal(isForbiddenCrossOriginForm(request, url, allowedOrigins), true);
});

test("requires a form content type for the cross-origin preview exception", () => {
  const request = new Request(previewUrl, {
    method: "POST",
    headers: { origin: "http://localhost:3001" },
  });

  assert.equal(isForbiddenCrossOriginForm(request, previewUrl, allowedOrigins), true);
});

test("keeps the cross-origin form restriction on other routes", () => {
  const url = new URL("http://localhost:3000/contact");
  const request = new Request(url, {
    method: "POST",
    headers: { origin: "http://localhost:3001", "content-type": "application/x-www-form-urlencoded" },
    body: "name=visitor",
  });

  assert.equal(isForbiddenCrossOriginForm(request, url, allowedOrigins), true);
});
