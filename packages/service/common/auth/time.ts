import {
  authAccessMaxAgeSeconds,
  authSessionMaxAgeSeconds,
} from "./policy.ts";

export function authNow() {
  return new Date().toISOString();
}

export function authExpiry(now = authNow()) {
  return new Date(Date.parse(now) + authSessionMaxAgeSeconds * 1000).toISOString();
}

export function authAccessExpiry(now = authNow()) {
  return new Date(Date.parse(now) + authAccessMaxAgeSeconds * 1000).toISOString();
}
