import { createHash, createHmac } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  auth,
  budgetedAuth,
  emailSignIn,
  pool,
  providers,
  publicSignup,
  rateLimits,
  removeSignIn,
  SIGN_IN_PAGE,
} from "./auth.js";
import { betterRequest, relay } from "./betterRelay.js";
import { neutralCallback } from "./callbackErrors.js";
import { callerFor, trustedClientIp } from "./caller.js";
import { ipKey } from "./rateLimits.js";
import { ipContext } from "./ipContext.js";
import { createNative, nativeSignInEnabled } from "./native.js";
import { createShutdown } from "./nativeShutdown.js";
import { createNativeRateLimits } from "./nativeRateLimits.js";
import {
  createNativePool,
  createNativeStore,
  NativeUnavailable,
} from "./nativeStore.js";
import { safeNext } from "./nextPath.js";
import { pokemonUpstream } from "./pokemonRoutes.js";
import { PublicReadLimiter } from "./publicReads.js";
import { sessionBody } from "./sessionView.js";
import {
  logRequest,
  REQUEST_ID_HEADER,
  ROUTE_HEADER,
  timed,
} from "./requestLog.js";
import {
  isFresh,
  linkedSignIns,
  sameSiteStart,
  signInsPage,
  type AccountRow,
  startFailureUrl,
  withQuery,
} from "./signIns.js";
import {
  identitySignature,
  RIFTBOUND_ANSWERS,
  riftboundRoute,
  type ImportRoute,
  type Upstream,
} from "./upstreams.js";

const origin = process.env.PUBLIC_ORIGIN || "http://localhost:5173";
const ownerEmail = (process.env.OWNER_EMAIL || "").trim().toLowerCase();
const apiOrigin = process.env.API_ORIGIN || "http://127.0.0.1:8000";
const internalSecret = process.env.INTERNAL_AUTH_SECRET || "";
// The Riftbound backend's origin, taken from RIFTBOUND_API_ORIGIN as `new URL(...).origin`, so a trailing slash or a path
// in the setting never changes the upstream path. Empty, unset or unparsable (the default) leaves /api/riftbound
// switched off, without a crash, and Riftbound's key unread.
const riftboundOrigin = originOf(process.env.RIFTBOUND_API_ORIGIN);
const riftboundKey = riftboundOrigin
  ? process.env.RIFTBOUND_INTERNAL_AUTH_SECRET || ""
  : "";
const PUBLIC_ART_PATH = /^\/api\/public\/(?:art|edition-art)\/[^/]+\/[^/]+$/;
if (
  !ownerEmail ||
  !internalSecret ||
  !process.env.BETTER_AUTH_SECRET ||
  !process.env.DATABASE_URL
) {
  throw new Error(
    "OWNER_EMAIL, INTERNAL_AUTH_SECRET, BETTER_AUTH_SECRET, DATABASE_URL are required"
  );
}
// Riftbound's backend must never accept a signature made with Pokémon's key or the session secret (#786).
if (
  riftboundOrigin &&
  (riftboundKey.length < 32 ||
    riftboundKey === internalSecret ||
    riftboundKey === process.env.BETTER_AUTH_SECRET)
) {
  throw new Error(
    "RIFTBOUND_INTERNAL_AUTH_SECRET must be at least 32 characters, and differ from INTERNAL_AUTH_SECRET and BETTER_AUTH_SECRET, while RIFTBOUND_API_ORIGIN is set"
  );
}
// Whatever NODE_ENV says: a gateway nobody can sign in to is a misconfiguration, not a deployment.
if (!emailSignIn && providers.length === 0) {
  throw new Error(
    "No sign-in method: configure a provider or set EMAIL_SIGN_IN=on"
  );
}

// Card art (#358): GET /api/art/{printing_id}/{size}. The gateway passes a 200 image answer as raw bytes; every other
// answer under /api/ goes through the text path below.
const ART_PATH = /^\/api\/art\/[^/]+\/[^/]+$/;
// A Printing with only fallback art gets a redirect to the linked TCGplayer image (#360, ADR 0020), and so does every
// Riftbound picture, on the same path behind /api/riftbound (#935) and on its public one (#1086). The gateway never follows
// it: it passes on a redirect to exactly this address shape and nothing else.
const ART_LINK =
  /^https:\/\/tcgplayer-cdn\.tcgplayer\.com\/product\/[0-9]{1,9}_(?:200|400)w\.jpg$/;

// Routes that carry a trusted three-second budget. Keep in step with BUDGETED_ROUTES in api/app/core/prices/price_budget.py;
// api/tests/test_trade_value.py fails when they differ.
const BUDGETED_ROUTES: { method: string; pattern: RegExp }[] = [
  { method: "POST", pattern: /^\/api\/prices\/editions$/ },
  { method: "GET", pattern: /^\/api\/decks\/[^/]+\/cost$/ },
  {
    method: "GET",
    pattern: /^\/api\/public\/decks\/[^/]+\/versions\/[^/]+\/cost$/,
  },
  { method: "GET", pattern: /^\/api\/want-list\/cost$/ },
  { method: "POST", pattern: /^\/api\/trades\/value$/ },
  { method: "POST", pattern: /^\/api\/sorting\/standing$/ },
  { method: "POST", pattern: /^\/api\/scanner\/printings$/ },
];
const BUDGET_MS = 3_000;
// The answer is gated at 3.0 s, so the abort fires early enough to write the 504 inside it.
const RESPONSE_MARGIN_MS = 100;
const BUDGET_BODY_BYTES = 16_384;
// Pokémon's POST routes whose bodies may pass the 16 KiB other routes accept, matched on the path alone (never the
// query). Their bodies are counted in bytes, refused with 413 as soon as the count passes the limit, and forwarded as the
// bytes that arrived. Each limit is no more than nginx's client_max_body_size for the path (deploy/docker/nginx.conf: 64k
// for the server, 5m for the Collection Import start route alone).
// - Decklist Import (#212): the review carries a pasted list of up to 20,000 characters (the API's IMPORT_TOO_LONG)
//   plus the collector's fixes, and creating the Deck carries up to 200 lines.
// - Collection Import changes (#230): a change names up to 1,000 rows by number and a request holds up to 100 changes,
//   so this limit is the real bound. Every row of a 10,000-row file ticked one by one is about 49 KB of row numbers.
// - Sort (#805, ADR 0028): up to 300 items (the API's MAX_SORT_ITEMS), about 57 KB with every number at its largest.
// - Scanner save (#806, ADR 0028): up to 200 items, each naming its Pile's Storage Leaf, about 25 KB with every count
//   at its largest: past 16 KiB.
// - Collection Import start (#226): the collector's file, up to the API's 5 MiB (collection_import_reader
//   MAX_IMPORT_BYTES), as raw bytes: a zip or a Windows-1252 export must reach the API unchanged.
const IMPORT_BODY_BYTES = 65_536;
const COLLECTION_IMPORT_BODY_BYTES = 5 * 1024 * 1024;
const IMPORT_ROUTES: ImportRoute[] = [
  { pattern: /^\/api\/decks\/import(?:\/review)?$/, limit: IMPORT_BODY_BYTES },
  { pattern: /^\/api\/moves\/sort$/, limit: IMPORT_BODY_BYTES },
  { pattern: /^\/api\/scanner\/save$/, limit: IMPORT_BODY_BYTES },
  {
    pattern: /^\/api\/collection-imports\/[^/]+\/changes$/,
    limit: IMPORT_BODY_BYTES,
  },
  {
    pattern: /^\/api\/collection-imports$/,
    limit: COLLECTION_IMPORT_BODY_BYTES,
  },
];

// Riftbound's sort (#953) and Collection Import (#787), on the path its backend reads (/api/<rest> for
// /api/riftbound/<rest>): the same limits as Pokémon's. Every other Riftbound body, its Decklist Import's included, keeps
// 16 KiB.
const RIFTBOUND_IMPORT_ROUTES: ImportRoute[] = [
  { pattern: /^\/api\/moves\/sort$/, limit: IMPORT_BODY_BYTES },
  {
    pattern: /^\/api\/collection-imports\/[^/]+\/changes$/,
    limit: IMPORT_BODY_BYTES,
  },
  {
    pattern: /^\/api\/collection-imports$/,
    limit: COLLECTION_IMPORT_BODY_BYTES,
  },
];

/** The body limit of a POST to `path` that may pass 16 KiB in `routes`, or undefined for every other request. */
function importLimit(
  method: string | undefined,
  path: string,
  routes: ImportRoute[]
) {
  if (method !== "POST") return undefined;
  return routes.find((route) => route.pattern.test(path))?.limit;
}

// The game backends behind /api/ (ADR 0023, amendment 3), each signed with its own key. /api/riftbound/<rest> goes to
// Riftbound and every other /api/ path to Pokémon. Pokémon's route features match Pokémon paths only. Each backend's
// import limits and download routes are its own: Pokémon streams an attachment from any route (Deck exports, the
// scanner's files, Collection Import's rows), Riftbound from its Collection Import rows and its TCGplayer text lists only.
// A redirect is never followed to Riftbound: the signature covers the path, so the backend would refuse the request at
// its new address, and the signed headers would go wherever the redirect points. The gateway answers 503 instead, except
// on Riftbound's picture paths, where it passes a linked picture's redirect (ART_LINK) to the browser unfollowed.
// Each backend counts its public reads apart, so reading one game's pages never uses up the other's allowance.
const upstreams: { pokemon: Upstream; riftbound: Upstream | null } = {
  pokemon: {
    origin: apiOrigin,
    key: internalSecret,
    route: (path, target) => ({ path, target }),
    routeFeatures: true,
    importRoutes: IMPORT_ROUTES,
    downloads: /^\/api\//,
    linkedArt: /^\/api\/(?:art|public\/edition-art)\/[^/]+\/[^/]+$/,
    publicReads: new PublicReadLimiter(),
    publicArt: new PublicReadLimiter(600),
    answers: null,
    redirect: "follow",
  },
  riftbound: riftboundOrigin
    ? {
        origin: riftboundOrigin,
        key: riftboundKey,
        route: riftboundRoute,
        routeFeatures: false,
        importRoutes: RIFTBOUND_IMPORT_ROUTES,
        downloads:
          /^\/api\/(?:collection-imports\/[^/]+\/(?:skipped|left-out)\.csv|(?:decks\/[^/]+|want-list)\/exports\/tcgplayer\.txt)$/,
        linkedArt: /^\/api\/(?:public\/)?art\/[^/]+\/[^/]+$/,
        publicReads: new PublicReadLimiter(),
        publicArt: new PublicReadLimiter(600),
        answers: RIFTBOUND_ANSWERS,
        redirect: "error",
      }
    : null,
};

class BudgetExceeded extends Error {}
class PayloadTooLarge extends Error {}
class RefusedAnswerType extends Error {
  name = "RefusedAnswerType";
}

function originOf(value: string | undefined): string {
  try {
    const url = new URL((value || "").trim());
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : "";
  } catch {
    return "";
  }
}

// The /api/riftbound namespace is decided twice, on the raw request target and on the normalised path (the URL parser
// resolves dot segments and reads a backslash as a slash). A target that the two readings place differently, or a raw
// target in the namespace that carries a dot segment (raw or percent-encoded), an encoded slash or a backslash, is
// answered 404 before any other check, so a Riftbound-looking target never reaches the Pokémon upstream and a
// Pokémon-looking one never reaches Riftbound.
// An absolute-form target (`http://host/api/...`) is read the same way, on the raw path after its authority, cut out by
// string parsing that neither decodes nor normalises. Riftbound routes are origin-form only: an absolute-form target
// that is in the namespace on either reading is refused whatever it contains. Other absolute-form targets, and `*` and
// authority-form targets, are not looked at and are handled as before.
const RIFTBOUND_RAW = /^\/api\/riftbound(?:[/\\]|$)/;
const ABSOLUTE_FORM = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*/;
const inRiftbound = (path: string) =>
  path === "/api/riftbound" || path.startsWith("/api/riftbound/");
function riftboundTargetRefused(request: IncomingMessage, path: string) {
  const target = request.url || "/";
  const authority = ABSOLUTE_FORM.exec(target);
  const raw = (authority ? target.slice(authority[0].length) : target).split(
    /[?#]/,
    1
  )[0];
  const rawIn = RIFTBOUND_RAW.test(raw);
  if (rawIn !== inRiftbound(path)) return true;
  if (!rawIn) return false;
  if (authority) return true;
  return (
    /%2f|%5c|\\/i.test(raw) ||
    raw.split("/").some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment))
  );
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of request) {
    body += chunk.toString();
    if (body.length > 16_384) throw new Error("Payload too large");
  }
  return body;
}

// Bytes, not characters: a multi-byte body must not slip under the cap. The bytes are returned as they arrived, never
// decoded, so they are hashed and forwarded unchanged.
async function readBytes(
  request: IncomingMessage,
  limit: number
): Promise<Buffer<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += piece.length;
    if (size > limit) throw new PayloadTooLarge();
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
}

const readBudgetedBody = (request: IncomingMessage) =>
  readBytes(request, BUDGET_BODY_BYTES);

// Rejects when the budget is spent. The wrapped work cannot always be cancelled (the session lookup takes no
// signal), so it is abandoned rather than awaited. An abandoned session lookup runs on budgetedAuth's own pool, whose
// statement, lock and acquire timeouts end it in PostgreSQL (auth/src/auth.ts).
function withinBudget<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  work.catch(() => undefined);
  if (milliseconds <= 0) return Promise.reject(new BudgetExceeded());
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new BudgetExceeded()), milliseconds);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function sameOrigin(request: IncomingMessage) {
  return request.headers.origin === origin;
}

function normalizedEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254
    ? email
    : null;
}

function hash(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

async function allowedSend(email: string, ip: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // A global transactional lock serializes checks even across gateway replicas.
    await client.query("SELECT pg_advisory_xact_lock(914701)");
    const emailKey = hash(email);
    const visitorKey = ipKey(ip);
    const result = await client.query<{
      minute: string;
      day: string;
      hour_ip: string;
      global_day: string;
    }>(
      `SELECT
      (SELECT count(*) FROM auth_send_event WHERE email_key=$1 AND sent_at > now()-interval '60 seconds') AS minute,
      (SELECT count(*) FROM auth_send_event WHERE email_key=$1 AND sent_at > now()-interval '1 day') AS day,
      (SELECT count(*) FROM auth_send_event WHERE ip_key=$2 AND sent_at > now()-interval '1 hour') AS hour_ip,
      (SELECT count(*) FROM auth_send_event WHERE sent_at > now()-interval '1 day') AS global_day`,
      [emailKey, visitorKey]
    );
    const counts = result.rows[0];
    const cap = Number(process.env.DAILY_SEND_CAP || 100);
    const permitted =
      Number(counts.minute) < 1 &&
      Number(counts.day) < 5 &&
      Number(counts.hour_ip) < 20 &&
      Number(counts.global_day) < cap;
    if (permitted)
      await client.query(
        "INSERT INTO auth_send_event(email_key,ip_key) VALUES($1,$2)",
        [emailKey, visitorKey]
      );
    await client.query("COMMIT");
    return permitted;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function authCounter(name: "sign_in_delivered" | "sign_in_failed") {
  try {
    await pool.query(
      `INSERT INTO operations_counter(name,count) VALUES($1,1)
      ON CONFLICT(name) DO UPDATE SET count=operations_counter.count+1,updated_at=now()`,
      [name]
    );
  } catch {
    console.error("Operational counter unavailable");
  }
}

function configuredProvider(id: string) {
  return providers.find((provider) => provider.id === id);
}

function redirect(
  response: ServerResponse,
  location: string,
  cookies: string[] = []
) {
  response.writeHead(302, {
    location,
    "cache-control": "no-store",
    ...(cookies.length ? { "set-cookie": cookies } : {}),
  });
  response.end();
}

async function session(request: IncomingMessage) {
  return auth.api.getSession({
    headers: new Headers({ cookie: request.headers.cookie || "" }),
  });
}

// Better Auth's account list for the signed-in collector (row id, provider id, link time). Only the Sign-ins routes call
// it, through the handler; /api/auth/list-accounts itself answers 404 from outside.
async function listAccounts(request: IncomingMessage): Promise<AccountRow[]> {
  const result = await auth.handler(
    betterRequest(origin, request, "/api/auth/list-accounts", undefined, {
      method: "GET",
    })
  );
  if (!result.ok) throw new Error("Account list unavailable");
  return (await result.json()) as AccountRow[];
}

// The session lookup for a budgeted route: the same session rules on a separate, bounded pool (auth/src/auth.ts).
// Call it outside any auth.handler context: better-auth's adapter context is global, and inside one this lookup would
// quietly use the shared pool.
async function budgetedSession(request: IncomingMessage) {
  return budgetedAuth.api.getSession({
    headers: new Headers({ cookie: request.headers.cookie || "" }),
  });
}

// Opt-in native iOS sign-in (auth/src/native.ts): off unless NATIVE_SIGN_IN=on, an invalid value or `on` in production stops
// the gateway here. While off, no native route exists and Authorization headers are ignored, as before.
const nativeEnabled = nativeSignInEnabled();
// All of its database work runs on its own small pool, behind its own admission (auth/src/nativeStore.ts), closed on shutdown.
const nativePool = nativeEnabled
  ? createNativePool(process.env.DATABASE_URL)
  : null;
if (nativePool) {
  nativePool.on("error", (error) => {
    console.error("Native credential pool failed", error.name);
  });
}
const native = nativePool
  ? createNative({
      store: createNativeStore(nativePool),
      origin,
      internalSecret,
      providers,
      rateLimits: createNativeRateLimits(),
      getSession: session,
      clientIp: trustedClientIp,
    })
  : null;

async function answer(request: IncomingMessage, response: ServerResponse) {
  // Monotonic receipt time, before any body read or session lookup: budgeted routes spend their three seconds from here.
  const received = performance.now();
  // Native sign-in only (auth/src/native.ts), and first of all: with the switch on, a request in the API namespace that
  // carries Authorization is either the one Collection read a native credential allows or a 401, decided before the
  // Pokémon target check, the alias rewrite, the Riftbound refusal, any session lookup, limiter or Origin check, and any
  // upstream contact. There is never a fallback to the cookie, and Authorization is never forwarded. The namespace is read
  // on the raw target and on the path the gateway would dispatch. Switch off, or no Authorization: nothing here runs.
  let nativeUser: string | null = null;
  if (native) {
    try {
      const dispatched = pokemonUpstream(request.url || "/", request.method);
      const dispatchedPath = dispatched
        ? new URL(dispatched, origin).pathname
        : undefined;
      if (native.apiAuthorization(request, dispatchedPath)) {
        nativeUser = await native.bearerUser(request);
        if (!nativeUser)
          return json(response, 401, { error: "Authentication required" });
      }
    } catch (error) {
      // A busy or slow credential database is a 503, never a cookie fallback, and says nothing more.
      if (!(error instanceof NativeUnavailable))
        console.error(
          "Gateway request failed",
          error instanceof Error ? error.name : "unknown"
        );
      return json(response, 503, { error: "Service temporarily unavailable" });
    }
  }
  // /api/pokemon is decided on the raw request target (auth/src/pokemonRoutes.ts), which never throws: a moved route is
  // handled below as its old /api twin, anything else under the prefix is a 404 before any session lookup, limiter or
  // upstream call, and before the target is parsed again.
  const moved = pokemonUpstream(request.url || "/", request.method);
  if (moved === null) return json(response, 404, { error: "Not found" });
  const requested = URL.parse(request.url || "/", origin);
  if (!requested) return json(response, 400, { error: "Bad request" });
  // Everything below sees the upstream path, so a /api/pokemon request is handled exactly as its old /api twin.
  const path = moved ? new URL(moved, origin).pathname : requested.pathname;
  const upstreamUrl = moved || request.url || "/";
  const notes = logRequest(response, request.method, path, received);
  try {
    if (riftboundTargetRefused(request, path))
      return json(response, 404, { error: "Not found" });
    if (path === "/auth/request-code" && request.method === "POST") {
      if (!emailSignIn) return json(response, 404, { error: "Not found" });
      if (!sameOrigin(request))
        return json(response, 403, { error: "Origin required" });
      const started = Date.now();
      const body = JSON.parse(await readBody(request));
      const email = normalizedEmail(body.email);
      if (email && (email === ownerEmail || publicSignup)) {
        try {
          const ip = trustedClientIp(request);
          if (await allowedSend(email, ip)) {
            const sent = await auth.handler(
              betterRequest(
                origin,
                request,
                "/api/auth/email-otp/send-verification-otp",
                JSON.stringify({ email, type: "sign-in" })
              )
            );
            await authCounter(sent.ok ? "sign_in_delivered" : "sign_in_failed");
          }
        } catch {
          await authCounter("sign_in_failed");
          console.error("Code delivery unavailable");
        }
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, 400 - (Date.now() - started)))
      );
      return json(response, 202, {
        message: "If this account can sign in, a code has been sent.",
      });
    }
    if (path === "/auth/verify-code" && request.method === "POST") {
      if (!emailSignIn) return json(response, 404, { error: "Not found" });
      if (!sameOrigin(request))
        return json(response, 403, { error: "Origin required" });
      const body = JSON.parse(await readBody(request));
      const email = normalizedEmail(body.email);
      if (
        !email ||
        (!publicSignup && email !== ownerEmail) ||
        !/^\d{6}$/.test(body.code)
      ) {
        return json(response, 401, {
          error: "Invalid or expired code. Request a new code.",
        });
      }
      const result = await auth.handler(
        betterRequest(
          origin,
          request,
          "/api/auth/sign-in/email-otp",
          JSON.stringify({ email, otp: body.code })
        )
      );
      if (!result.ok)
        return json(response, 401, {
          error: "Invalid or expired code. Request a new code.",
        });
      const verified = (await result.clone().json()) as {
        user?: { id?: string };
      };
      if (!verified.user?.id)
        return json(response, 503, {
          error: "Service temporarily unavailable",
        });
      const cookies = result.headers.getSetCookie();
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "set-cookie": cookies,
      });
      response.end(JSON.stringify({ signedIn: true }));
      return;
    }
    if (path === "/auth/methods" && request.method === "GET") {
      // The same answer for everyone: nothing here depends on cookies or accounts.
      return json(response, 200, {
        providers: providers.map(({ id, name }) => ({ id, name })),
        emailSignIn,
      });
    }
    // Whether Riftbound is on, for everyone alike: the web server asks before it serves the /riftbound page, so the page
    // and /api/riftbound follow one setting. Off, this is an unknown path (404 below), as in a gateway without it.
    if (
      path === "/auth/riftbound" &&
      request.method === "GET" &&
      upstreams.riftbound
    ) {
      response.writeHead(204, { "cache-control": "no-store" });
      response.end();
      return;
    }
    const signInStart = /^\/auth\/sign-in\/([^/]+)$/.exec(path);
    if (signInStart && request.method === "GET") {
      const provider = configuredProvider(signInStart[1]);
      if (!provider) return json(response, 404, { error: "Not found" });
      // Each start writes a Better Auth verification row: 60 per trusted IP per hour, shared with link starts.
      try {
        if (!(await rateLimits.allowStart(trustedClientIp(request))))
          return redirect(
            response,
            `${SIGN_IN_PAGE}?provider=${provider.id}&error=too_many_sign_ups`
          );
        const next = safeNext(
          new URL(request.url || "/", origin).searchParams.get("next"),
          nativeEnabled
        );
        const started = await auth.handler(
          betterRequest(
            origin,
            request,
            "/api/auth/sign-in/social",
            JSON.stringify({
              provider: provider.id,
              callbackURL: next,
              newUserCallbackURL: next,
              // The provider id lets the page name the provider in its message.
              errorCallbackURL: `${SIGN_IN_PAGE}?provider=${provider.id}`,
            }),
            { method: "POST", originHeader: origin }
          )
        );
        // Better Auth answers 200 with the provider URL; a sign-in button is a plain link, so the gateway redirects.
        const location = started.ok ? started.headers.get("location") : null;
        if (!location) throw new Error("Sign-in start failed");
        return redirect(response, location, started.headers.getSetCookie());
      } catch (error) {
        console.error(
          "Sign-in start failed",
          error instanceof Error ? error.name : "unknown"
        );
        return redirect(
          response,
          startFailureUrl(SIGN_IN_PAGE, `provider=${provider.id}`)
        );
      }
    }
    const callback = /^\/api\/auth\/callback\/([^/]+)$/.exec(path);
    if (
      callback &&
      request.method === "GET" &&
      configuredProvider(callback[1])
    ) {
      try {
        // The signup gate reads the trusted client IP from this context (auth/src/ipContext.ts), never from a header.
        const result = await ipContext.run(
          { ip: trustedClientIp(request) },
          () =>
            auth.handler(
              betterRequest(origin, request, path, undefined, {
                forwardQuery: true,
              })
            )
        );
        return await relay(response, neutralCallback(result, publicSignup), {
          forwardLocation: true,
        });
      } catch (error) {
        console.error(
          "OAuth callback failed",
          error instanceof Error ? error.name : "unknown"
        );
        return redirect(
          response,
          `${SIGN_IN_PAGE}?error=internal_server_error`
        );
      }
    }
    // Better Auth's own endpoints are never reachable from outside; only the gateway routes above call them.
    if (path === "/api/auth" || path.startsWith("/api/auth/"))
      return json(response, 404, { error: "Not found" });
    if (path === "/auth/session" && request.method === "GET") {
      return json(
        response,
        200,
        sessionBody(
          await session(request),
          providers.map((p) => p.imageHost)
        )
      );
    }
    // The Sign-ins page (auth/src/signIns.ts): list, link and unlink, for the signed-in collector only.
    if (path === "/auth/sign-ins" && request.method === "GET") {
      if (!(await session(request)))
        return json(response, 401, { error: "Authentication required" });
      return json(response, 200, {
        signIns: linkedSignIns(await listAccounts(request), providers),
      });
    }
    const linkStart = /^\/auth\/link\/([^/]+)$/.exec(path);
    if (linkStart && request.method === "GET") {
      const provider = configuredProvider(linkStart[1]);
      if (!provider) return json(response, 404, { error: "Not found" });
      const page = signInsPage(requested.searchParams, !!upstreams.riftbound);
      const back = withQuery(page, `provider=${provider.id}`);
      // A plain link that carries the session cookie: never started from another site.
      if (!sameSiteStart(request.headers))
        return redirect(response, `${back}&error=cross_site_request`);
      const current = await session(request);
      if (!current)
        return redirect(
          response,
          `${SIGN_IN_PAGE}?next=${encodeURIComponent(page)}`
        );
      // Better Auth checks freshness only for unlinking; the gateway applies the same rule to link starts.
      if (!isFresh(current.session.createdAt))
        return redirect(response, `${back}&error=recent_sign_in_required`);
      try {
        if (!(await rateLimits.allowStart(trustedClientIp(request))))
          return redirect(response, `${back}&error=too_many_sign_ups`);
        const started = await auth.handler(
          betterRequest(
            origin,
            request,
            "/api/auth/link-social",
            JSON.stringify({
              provider: provider.id,
              callbackURL: page,
              errorCallbackURL: back,
            }),
            { method: "POST", originHeader: origin }
          )
        );
        // Like a sign-in start: Better Auth answers 200 with the provider URL, and the gateway redirects.
        const location = started.ok ? started.headers.get("location") : null;
        if (!location) throw new Error("Link start failed");
        return redirect(response, location, started.headers.getSetCookie());
      } catch (error) {
        console.error(
          "Link start failed",
          error instanceof Error ? error.name : "unknown"
        );
        return redirect(
          response,
          startFailureUrl(page, `provider=${provider.id}`)
        );
      }
    }
    const unlink = /^\/auth\/unlink\/([^/]+)$/.exec(path);
    if (unlink && request.method === "POST") {
      if (!sameOrigin(request))
        return json(response, 403, { error: "Origin required" });
      const provider = configuredProvider(unlink[1]);
      if (!provider) return json(response, 404, { error: "Not found" });
      const current = await session(request);
      if (!current)
        return json(response, 401, { error: "Authentication required" });
      if (!isFresh(current.session.createdAt))
        return json(response, 403, { code: "recent_sign_in_required" });
      const result = await removeSignIn({
        userId: current.user.id,
        sessionId: current.session.id,
        providerId: provider.id,
      });
      if (result.kind === "not-linked")
        return json(response, 404, { error: "Not found" });
      if (result.kind === "last")
        return json(response, 400, { code: "FAILED_TO_UNLINK_LAST_ACCOUNT" });
      if (result.kind === "not-fresh")
        return json(response, 403, { code: "recent_sign_in_required" });
      return json(response, 200, { unlinked: provider.id });
    }
    if (path === "/auth/sign-out" && request.method === "POST") {
      if (!sameOrigin(request))
        return json(response, 403, { error: "Origin required" });
      const result = await auth.handler(
        betterRequest(origin, request, "/api/auth/sign-out", "{}")
      );
      return await relay(response, result);
    }
    if (native && path.startsWith("/auth/native/")) {
      if (await native.handle(request, response, path)) return;
    }
    if (path.startsWith("/api/")) {
      // /api/riftbound is off unless a Riftbound upstream is configured, and its bare prefix is not a route: 404 before
      // any session lookup or upstream contact. riftboundTargetRefused above has already refused any target whose raw and
      // normalised readings disagree about the namespace, so a Riftbound path never reaches Pokémon or the reverse.
      const backend = inRiftbound(path)
        ? upstreams.riftbound
        : upstreams.pokemon;
      const route = backend?.route(path, upstreamUrl);
      if (!backend || !route)
        return json(response, 404, { error: "Not found" });
      const answers = backend.answers;
      if (answers) response.setHeader("x-content-type-options", "nosniff");
      const features = backend.routeFeatures;
      // Every route its backend reads under /api/public/ is an anonymous GET: the gateway never looks up a session for it
      // and never forwards an identity, whatever cookies arrive (Published Deck snapshots, discovery, the sitemap and
      // nested routes such as the Published Deck cost). It is decided on the path the backend reads and is sent, so no
      // spelling can be public here and private there.
      const publicPath = route.path.startsWith("/api/public/");
      const refusedMethod = publicPath && request.method !== "GET";
      if (
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        !sameOrigin(request) &&
        // Riftbound's public paths answer 405 from any origin; Pokémon's keep 403 from another one.
        (features || !refusedMethod)
      )
        return json(response, 403, { error: "Origin required" });
      const artPath = features && ART_PATH.test(path);
      // Where the backend may answer a linked picture's redirect (ART_LINK).
      const artLinkPath = backend.linkedArt.test(route.path);
      const publicArtPath = PUBLIC_ART_PATH.test(route.path);
      const healthPath = features && path === "/api/health";
      // No public route takes another method, so any other method (HEAD included) is refused here, before a session
      // lookup, the read limiter or a body read; the unread body closes the connection.
      if (refusedMethod) {
        response.setHeader("allow", "GET");
        response.setHeader("connection", "close");
        return json(response, 405, { error: "Method not allowed" });
      }
      const limiter = publicArtPath ? backend.publicArt : backend.publicReads;
      if (publicPath && !limiter.take(trustedClientIp(request))) {
        response.setHeader("retry-after", limiter.retryAfter().toString());
        return json(response, 429, {
          error: "Too many public requests. Retry shortly.",
        });
      }
      const budgeted =
        features &&
        BUDGETED_ROUTES.some(
          (route) => route.method === request.method && route.pattern.test(path)
        );
      const left = () =>
        BUDGET_MS - RESPONSE_MARGIN_MS - (performance.now() - received);
      const current = nativeUser
        ? { user: { id: nativeUser } }
        : publicPath || healthPath
          ? null
          : await timed(
              budgeted
                ? withinBudget(budgetedSession(request), left())
                : session(request),
              (milliseconds) => (notes.sessionMs = milliseconds)
            );
      if (!current && !publicPath && !healthPath)
        return json(response, 401, { error: "Authentication required" });
      // Riftbound's other bodies are counted in bytes against the gateway's standard 16 KiB (413 past it); Pokémon's go
      // through the text reader.
      const limit =
        importLimit(request.method, route.path, backend.importRoutes) ??
        (features ? undefined : 16_384);
      const body: string | Buffer<ArrayBuffer> =
        request.method === "GET" || request.method === "HEAD"
          ? ""
          : budgeted
            ? await withinBudget(readBudgetedBody(request), left())
            : limit !== undefined
              ? await readBytes(request, limit)
              : await readBody(request);
      const stamp = Math.floor(Date.now() / 1000).toString();
      const bodyHash = hash(body);
      // A fresh header map: no client x-internal-* header ever reaches a backend.
      const headers: Record<string, string> = {
        [REQUEST_ID_HEADER]: notes.id,
      };
      if (current) {
        headers["x-internal-user"] = current.user.id;
        headers["x-internal-time"] = stamp;
        headers["x-internal-signature"] = identitySignature(
          backend.key,
          request.method,
          route.path,
          bodyHash,
          current.user.id,
          stamp
        );
      }
      let controller: AbortController | undefined;
      let timer: NodeJS.Timeout | undefined;
      if (budgeted && (current || publicPath)) {
        // A separately signed budget: what is left of the three seconds, for this caller and this exact request.
        // A public read is always an anonymous caller (anon:<keyed digest>), even with a valid session cookie.
        const milliseconds = Math.floor(left());
        if (milliseconds <= 0) throw new BudgetExceeded();
        // Epoch milliseconds, taken before the abort timer below is armed: the API counts the time since then (transit,
        // queueing, its own body read) against the budget, because the abort runs from here. The identity stamp above
        // stays in seconds.
        const budgetStamp = Date.now().toString();
        const caller = callerFor(request, current);
        headers["x-internal-budget-ms"] = String(milliseconds);
        headers["x-internal-budget-time"] = budgetStamp;
        headers["x-internal-caller"] = caller;
        headers["x-internal-budget-signature"] = createHmac(
          "sha256",
          internalSecret
        )
          .update(
            `budget\n${request.method}\n${path}\n${bodyHash}\n${caller}\n${milliseconds}\n${budgetStamp}`
          )
          .digest("hex");
        controller = new AbortController();
        timer = setTimeout(() => controller!.abort(), milliseconds);
      }
      // An empty Buffer is truthy: test the length, not the body.
      if (body.length > 0)
        headers["content-type"] =
          request.headers["content-type"] || "application/json";
      try {
        notes.forwarded = true;
        const upstream = await timed(
          fetch(`${backend.origin}${route.target}`, {
            method: request.method,
            headers,
            body: body.length > 0 ? body : undefined,
            signal: controller?.signal,
            redirect:
              artLinkPath || publicArtPath ? "manual" : backend.redirect,
          }),
          (milliseconds) => (notes.upstreamMs = milliseconds)
        );
        // Both games' APIs name a route from /api/, so Riftbound's is put back under the prefix its caller used.
        notes.route = upstream.headers
          .get(ROUTE_HEADER)
          ?.replace(" /api/", features ? " /api/" : " /api/riftbound/");
        // The caller can leave while fetch is waiting for upstream headers. Do not create a Readable for a
        // closed destination: pipeline can reject during setup before installing its source error listeners
        // (Node 26), leaving fromWeb's later upstream error unhandled. Release the body at the Web Stream boundary.
        if (response.destroyed) {
          await upstream.body?.cancel();
          return;
        }
        const link = upstream.headers.get("location");
        if (
          artLinkPath &&
          upstream.status === 302 &&
          link &&
          ART_LINK.test(link)
        ) {
          response.writeHead(302, {
            location: link,
            "cache-control":
              upstream.headers.get("cache-control") || "no-store",
          });
          response.end();
          return;
        }
        const type = upstream.headers.get("content-type");
        const disposition = upstream.headers.get("content-disposition");
        if (
          backend.downloads.test(route.path) &&
          disposition &&
          /^attachment(?:;|$)/i.test(disposition) &&
          (!answers || answers.download.test(type ?? "")) &&
          upstream.body
        ) {
          // A file download (Deck exports): forward the disposition and stream without buffering. A client
          // disconnect or an upstream failure tears the pipe down.
          response.writeHead(upstream.status, {
            "content-type": type || "application/octet-stream",
            "content-disposition": disposition,
            "cache-control": "no-store",
            ...(upstream.headers.has("x-robots-tag")
              ? { "x-robots-tag": upstream.headers.get("x-robots-tag")! }
              : {}),
          });
          await pipeline(
            Readable.fromWeb(
              upstream.body as import("node:stream/web").ReadableStream
            ),
            response
          );
          return;
        }
        const artType = type || "";
        if (
          (artPath || (features && publicArtPath)) &&
          upstream.status === 200 &&
          upstream.body &&
          /^image\/(webp|png|jpeg)$/.test(artType)
        ) {
          // Card art (#358): the text path below would decode these bytes as UTF-8 and corrupt them, and it would force
          // no-store on a picture the API marks cacheable. Forward an allowlist of headers only (never a cookie or a
          // CORS header) and stream; isolation headers are always set here, whatever the API sent.
          const length = upstream.headers.get("content-length");
          response.writeHead(200, {
            "content-type": artType,
            ...(length && !upstream.headers.has("content-encoding")
              ? { "content-length": length }
              : {}),
            "cache-control":
              upstream.headers.get("cache-control") || "no-store",
            "cross-origin-resource-policy": "same-origin",
            "x-content-type-options": "nosniff",
          });
          await pipeline(
            Readable.fromWeb(
              upstream.body as import("node:stream/web").ReadableStream
            ),
            response
          );
          return;
        }
        // Refused before its body is read, so a refused answer that never ends can't hold the request open.
        if (answers && type !== null && !answers.other.test(type)) {
          await upstream.body?.cancel();
          throw new RefusedAnswerType();
        }
        // Read the whole body before the status line, so a budget abort mid-body can still answer 504.
        const text = await upstream.text();
        // An answer without a type is sent on only when it is empty, so it has nothing to run.
        if (answers && type === null && text) throw new RefusedAnswerType();
        response.writeHead(upstream.status, {
          "content-type": type || "application/json",
          "cache-control": "no-store",
          // A temporary art failure tells the client when to ask again (#396).
          ...(artPath &&
          upstream.status === 503 &&
          upstream.headers.has("retry-after")
            ? { "retry-after": upstream.headers.get("retry-after")! }
            : {}),
          ...(upstream.headers.has("x-robots-tag")
            ? { "x-robots-tag": upstream.headers.get("x-robots-tag")! }
            : {}),
        });
        response.end(text);
      } catch (error) {
        if (controller?.signal.aborted) throw new BudgetExceeded();
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
      return;
    }
    json(response, 404, { error: "Not found" });
  } catch (error) {
    if (response.destroyed || response.headersSent) {
      // A failure after the status line (a download pipe): the only honest signal left is a broken connection.
      response.destroy();
      return;
    }
    if (error instanceof BudgetExceeded)
      return json(response, 504, { detail: { code: "PRICE_DEADLINE" } });
    if (error instanceof NativeUnavailable)
      return json(response, 503, { error: "Service temporarily unavailable" });
    if (error instanceof PayloadTooLarge) {
      response.setHeader("connection", "close");
      return json(response, 413, { error: "Payload too large" });
    }
    console.error(
      "Gateway request failed",
      error instanceof Error ? error.name : "unknown"
    );
    json(response, 503, { error: "Service temporarily unavailable" });
  }
}

const server = createServer((request, response) => {
  // Anything answer() lets through ends this one request. Unhandled, it would end the process and everyone's requests.
  answer(request, response).catch((error) => {
    console.error(
      "Gateway request failed",
      error instanceof Error ? error.name : "unknown"
    );
    response.destroy();
  });
});

if (nativePool) {
  // Node's default maxHeadersCount (2000) silently drops header fields past it, which could hide an Authorization, or a
  // duplicate Authorization, Cookie or Origin, from every check above. The parser's byte limit (16 KiB) still bounds how
  // many fit, and with it nothing is dropped. Off, the server keeps its default.
  server.maxHeadersCount = 0;
  const shutdown = createShutdown({
    server,
    pool: nativePool,
    exit: (code) => process.exit(code),
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => void shutdown());
}

server.listen(
  Number(process.env.AUTH_PORT || 3001),
  process.env.AUTH_HOST || "127.0.0.1"
);
