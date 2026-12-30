import { createHmac } from "node:crypto";
import type { PublicReadLimiter } from "./publicReads.js";

/** The path a game backend reads for a request, which the gateway signs, and the target the gateway fetches there. */
export type Route = { path: string; target: string };

/** A POST route whose body may pass the 16 KiB every other route takes, and the most bytes it takes. */
export type ImportRoute = { pattern: RegExp; limit: number };

/** The content types a backend's answers may carry, each a match on the whole header: with an attachment, and without. */
export type AnswerTypes = { download: RegExp; other: RegExp };

/**
 * Riftbound's service answers with JSON and plain text, and its listed downloads with text or CSV. Anything else, a page
 * above all, would run on the site's own address as the visitor. Matching the whole header also refuses two types in one
 * answer, which fetch joins with a comma and a browser may read as the last one.
 */
export const RIFTBOUND_ANSWERS: AnswerTypes = {
  download: /^text\/(?:plain|csv)(?:; ?charset=utf-8)?$/i,
  other: /^(?:application\/json|text\/plain)(?:; ?charset=utf-8)?$/i,
};

/**
 * A game backend behind /api/ (ADR 0023, amendment 3). The gateway signs the collector's user id for it with its own key,
 * over the path it reads. Pokémon's budget, stored art and health routes apply only where `routeFeatures` is set. On every
 * backend, a path it reads under /api/public/ is an anonymous GET.
 * Each backend has its own import limits and download routes, matched on the path it reads (`Route.path`).
 */
export type Upstream = {
  origin: string;
  key: string;
  /** Where a request at `path` (target `target`) goes on this backend, or null when it is not a route (404). */
  route: (path: string, target: string) => Route | null;
  routeFeatures: boolean;
  /** Bodies past 16 KiB: counted in bytes, refused with 413 past the limit, and forwarded as the bytes that arrived. */
  importRoutes: ImportRoute[];
  /** Where an attachment answer streams with its content type and disposition, instead of being relayed as text. */
  downloads: RegExp;
  /** Where a redirect to a linked picture goes on to the browser. */
  linkedArt: RegExp;
  /** How often one visitor may read the backend's public pages, and their pictures. */
  publicReads: PublicReadLimiter;
  publicArt: PublicReadLimiter;
  /** The only types of answer sent on, with `nosniff`; any other is a 503. Null sends every type on as it came. */
  answers: AnswerTypes | null;
  /** Whether the gateway follows a redirect from this backend, sending the signed request again to wherever it points. */
  redirect: "follow" | "error";
};

/** The x-internal-signature that api/app/identity.py and api/app/games/riftbound/identity.py check. */
export function identitySignature(
  key: string,
  method: string | undefined,
  path: string,
  bodyHash: string,
  user: string,
  stamp: string
): string {
  return createHmac("sha256", key)
    .update(`${method}\n${path}\n${bodyHash}\n${user}\n${stamp}`)
    .digest("hex");
}

/**
 * /api/riftbound/<rest> on the Riftbound backend: fetched as /api/<rest> with the query kept, and signed over /api/<rest>
 * percent-decoded, which is how Starlette's request.url.path reads it. The bare prefix is not a route, and neither is a
 * path that does not decode or that decodes to a character the backend reads differently (`?`, `#`, a backslash or a
 * control character).
 */
export function riftboundRoute(path: string, target: string): Route | null {
  const rest = path.slice("/api/riftbound".length);
  if (rest === "" || rest === "/") return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent("/api" + rest);
  } catch {
    return null;
  }
  if (/[?#\\\x00-\x1f\x7f]/.test(decoded)) return null;
  return {
    path: decoded,
    target: "/api" + rest + new URL(target, "http://gateway").search,
  };
}
