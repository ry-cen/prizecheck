import { DEFAULT_PATH } from "./publicRoutes";

const PROBE = "http://next.invalid";

/**
 * Where a `next` in the address may lead after an email-code sign-in: a path inside PrizeCheck, never another site and
 * never the API or the gateway's own routes. Anything else is Collection. The same rules as the gateway's safeNext
 * (auth/src/nextPath.ts), which provider sign-ins go through; auth/tests/support/next-cases.ts tests both. The checks
 * read the resolved path, because `/.//evil.example` only becomes `//evil.example` once its dots are resolved.
 */
export function safeNext(value: string): string {
  if (
    value.length > 2048 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  )
    return DEFAULT_PATH;
  let url: URL;
  let path: string;
  try {
    url = new URL(value, PROBE);
    path = decodeURIComponent(url.pathname).toLowerCase();
  } catch {
    return DEFAULT_PATH;
  }
  if (
    url.origin !== PROBE ||
    url.pathname.startsWith("//") ||
    /%2f|%5c/i.test(url.pathname) ||
    /^\/(api|auth)(\/|$)/.test(path)
  )
    return DEFAULT_PATH;
  return `${url.pathname}${url.search}${url.hash}`;
}
