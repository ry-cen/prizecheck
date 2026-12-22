import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

/** Set by the API (api/app/core/ops/request_times.py): the route template that answered. Never sent to a browser. */
export const ROUTE_HEADER = "x-prizecheck-route";
/** Names one request in the gateway's and the API's log lines. Made here; a client's own header is never forwarded. */
export const REQUEST_ID_HEADER = "x-request-id";

/** What the handler learns about a request while it runs. Times are milliseconds. */
export type RequestNotes = {
  id: string;
  /** The API's route template, once it has answered. */
  route?: string;
  /** Sent on to the API, which may have failed or been abandoned before naming its route. */
  forwarded?: boolean;
  sessionMs?: number;
  upstreamMs?: number;
};

const OWN_ROUTES =
  /^\/auth\/(?:session|methods|sign-ins|sign-out|request-code|verify-code)$/;
const PROVIDER_ROUTES =
  /^(\/auth\/(?:sign-in|link|unlink)|\/api\/auth\/callback)\/[^/]+$/;

/**
 * A name for a request the API did not answer, from fixed words only: paths can carry capability tokens (Invite Links,
 * Published Decks), so an unknown path is never written.
 */
export function gatewayRoute(path: string): string {
  if (OWN_ROUTES.test(path)) return path;
  const provider = PROVIDER_ROUTES.exec(path);
  if (provider) return `${provider[1]}/{provider}`;
  if (path.startsWith("/auth/native/")) return "/auth/native";
  return "(gateway)";
}

/** A request the API never named, by game: Riftbound's API names its routes as Pokémon's does, so only the prefix tells. */
const forwardedRoute = (path: string) =>
  path.startsWith("/api/riftbound/") ? "/api/riftbound (api)" : "(api)";

const rounded = (value: number | undefined) =>
  value === undefined ? undefined : Math.round(value * 10) / 10;

/**
 * Writes one JSON line when the answer has been sent or the caller has left (`aborted`). `ms` is the whole time in the
 * gateway: `session_ms` of it looked up the session and `upstream_ms` waited for the API's answer to start. A caller who
 * left before any answer is status 499 (Node's default 200 would count it as a success). `(api)` is a request the API
 * never named; its own line, with the same id, has the route.
 */
export function logRequest(
  response: ServerResponse,
  method: string | undefined,
  path: string,
  received: number,
  write: (line: string) => void = console.log
): RequestNotes {
  const notes: RequestNotes = { id: randomBytes(8).toString("hex") };
  if (path === "/api/health") return notes;
  response.once("close", () => {
    write(
      JSON.stringify({
        at: new Date().toISOString(),
        service: "gateway",
        id: notes.id,
        route:
          notes.route ??
          `${method} ${notes.forwarded ? forwardedRoute(path) : gatewayRoute(path)}`,
        status: response.headersSent ? response.statusCode : 499,
        ms: rounded(performance.now() - received),
        session_ms: rounded(notes.sessionMs),
        upstream_ms: rounded(notes.upstreamMs),
        ...(response.writableFinished ? {} : { aborted: true }),
      })
    );
  });
  return notes;
}

/** Runs `work` and hands its duration to `done`, whether it succeeds or fails. */
export async function timed<T>(
  work: Promise<T>,
  done: (milliseconds: number) => void
): Promise<T> {
  const started = performance.now();
  try {
    return await work;
  } finally {
    done(performance.now() - started);
  }
}
