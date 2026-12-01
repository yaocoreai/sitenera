import type { RequestCookies } from "../route/cookie.ts";
import { authAccessMaxAgeSeconds, authSessionMaxAgeSeconds } from "./policy.ts";

export function setAccessCookie(cookie: RequestCookies, name: string, token: string) {
  cookie.set(name, token, {
    maxAge: authAccessMaxAgeSeconds,
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });
}

export function setRefreshCookie(cookie: RequestCookies, name: string, token: string) {
  cookie.set(name, token, {
    maxAge: authSessionMaxAgeSeconds,
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });
}

export function clearAuthCookie(cookie: RequestCookies, name: string) {
  cookie.clear(name, { path: "/" });
}
