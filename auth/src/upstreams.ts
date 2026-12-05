import { createHmac } from "node:crypto";

/** The path a game backend reads for a request, which the gateway signs, and the target the gateway fetches there. */
export type Route = { path: string; target: string };

/**
 * A game backend behind /api/ (ADR 0023, amendment 3). The gateway signs the collector's user id for it with its own key,
 * over the path it reads. Pokémon's route tables (budgets, import limits, art, public reads, health and downloads) apply
 * only where `routeFeatures` is set.
 */
export type Upstream = {
  origin: string;
  key: string;
  /** Where a request at `path` (target `target`) goes on this backend, or null when it is not a route (404). */
  route: (path: string, target: string) => Route | null;
  routeFeatures: boolean;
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
