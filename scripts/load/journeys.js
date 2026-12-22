// Collector traffic for scripts/load_test.py. The request lists were recorded from the real web app (docs/operations/
// performance.md says how). USERS active collectors each repeat: open the app now and then, act every 4 to 12 seconds,
// and read the conversation pulse. ROUTE instead repeats one request with no pauses, to find that route's cost.
import http from "k6/http";
import crypto from "k6/crypto";
import { sleep } from "k6";
import { Counter, Trend } from "k6/metrics";

const GATEWAY = __ENV.GATEWAY;
const USERS = Number(__ENV.USERS || 10);
const DURATION = Number(__ENV.SECONDS || 45);
const ROUTE = __ENV.ROUTE;
const OPEN_SHARE = 0.05; // one app open for every 19 actions
const COLD_SHARE = 0.3; // opens with an empty browser cache; the others already hold their card images
const TERMS = [
  "pikachu",
  "char",
  "ex",
  "boss",
  "energy",
  "mew",
  "ultra ball",
  "eevee",
  "trainer",
  "gard",
];

// Each collector's Deck, Printing and Edition ids, written by scripts/load_test.py so no timed request has to look them up.
const COLLECTORS = JSON.parse(open("/data/collectors.json"));

const page = new Trend("page_ms", true);
const opened = new Trend("open_ms", true);
const failed = new Counter("failed");

// Every route is its own metric, so the summary has percentiles for each.
const ROUTES = {
  session: "/auth/session",
  "admin probe": "/api/pokemon/admin/catalog-runs",
  friends: "/api/social/friends",
  inbox: "/api/social/inbox",
  pulse: "/api/threads/pulse",
  preferences: "/api/settings/preferences",
  undo: "/api/moves/undo",
  "location tree": "/api/location-tree",
  holdings: "/api/collection/holdings?sort=name-asc",
  borrowed: "/api/collection/borrowed?sort=name-asc",
  replacements: "/api/pokemon/catalog/edition-replacements",
  "collection sets": "/api/collection/sets",
  publications: "/api/publications",
  decks: "/api/decks",
  "format checks": "/api/decks/{deck}/format-checks",
  "deck cost": "/api/decks/{deck}/cost",
  "deck detail": "/api/decks/{deck}",
  "catalog browse": "/api/pokemon/catalog/editions",
  "catalog search": "/api/pokemon/catalog/editions?q={term}",
  loans: "/api/loans?group=open",
  discovery: "/api/social/discovery",
  trades: "/api/trades?group=open",
  art: "/api/art/{printing}/small",
  prices: "/api/pokemon/prices/editions",
  "add cards": "/api/holdings/batch",
  health: "/api/health",
};
const trends = {};
for (const name in ROUTES)
  trends[name] = new Trend(`route_${name.replace(/ /g, "_")}`, true);

export const options = {
  scenarios: {
    load: ROUTE
      ? {
          executor: "constant-vus",
          vus: USERS,
          duration: `${DURATION}s`,
          exec: "single",
        }
      : {
          executor: "constant-vus",
          vus: USERS,
          duration: `${DURATION}s`,
          exec: "collector",
          gracefulStop: "15s",
        },
  },
  batch: 100,
  batchPerHost: 100, // production serves HTTP/2, so a browser sends a page's requests together
  summaryTrendStats: ["count", "med", "p(95)", "p(99)", "max"],
};

function login(n) {
  const token = `load-token-${n}`;
  const signature = crypto.hmac(
    "sha256",
    __ENV.SESSION_SECRET,
    token,
    "base64"
  );
  return {
    Cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
    Origin: "http://localhost:5199",
  };
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function send(user, wanted) {
  const responses = http.batch(
    wanted.map(([name, fill, body]) => {
      let url = GATEWAY + ROUTES[name];
      for (const key in fill || {})
        url = url.replace(`{${key}}`, encodeURIComponent(fill[key]));
      const headers = body
        ? { ...user.headers, "Content-Type": "application/json" }
        : user.headers;
      return {
        method: body ? "POST" : "GET",
        url,
        body: body ? JSON.stringify(body) : null,
        params: { headers, redirects: 0, timeout: "30s" },
      };
    })
  );
  responses.forEach((response, i) => {
    const name = wanted[i][0];
    trends[name].add(response.timings.duration);
    // 403 is the expected answer to the owner probe; 302 is a linked card image.
    const expected =
      name === "admin probe"
        ? 403
        : response.status === 302 && name === "art"
          ? 302
          : 200;
    if (response.status !== expected) {
      failed.add(1, { route: name, status: String(response.status) });
      if (failures++ < 2)
        console.error(
          `${name} ${response.status} ${String(response.body).slice(0, 120)}`
        );
    }
  });
  return responses;
}

let failures = 0;
let user = null;

function known(n) {
  if (!user || user.n !== n) user = { n, headers: login(n), ...COLLECTORS[n] };
  return user;
}

const art = (u, count) =>
  u.printings.length
    ? Array.from({ length: count }, () => [
        "art",
        { printing: pick(u.printings) },
      ])
    : [];

function openApp(u, cold) {
  const started = Date.now();
  send(u, [["session"]]);
  send(
    u,
    [
      "admin probe",
      "friends",
      "inbox",
      "pulse",
      "preferences",
      "undo",
      "location tree",
      "holdings",
    ].map((name) => [name])
  );
  page.add(Date.now() - started); // the first page of cards is on screen
  const rest = [
    "borrowed",
    "replacements",
    "collection sets",
    "publications",
    "decks",
    "catalog browse",
    "discovery",
  ].map((name) => [name]);
  for (let i = 0; i < 5; i++) rest.push(["loans"]);
  for (let i = 0; i < 3; i++) rest.push(["trades"]);
  for (const deck of u.decks)
    rest.push(["format checks", { deck }], ["deck cost", { deck }]);
  send(u, cold ? rest.concat(art(u, 54)) : rest);
  opened.add(Date.now() - started);
}

const ACTIONS = [
  [
    30,
    (u) => {
      send(u, [["catalog search", { term: pick(TERMS) }]]);
      send(u, [
        [
          "prices",
          null,
          { edition_ids: [...new Set(u.editions)].slice(0, 50) },
        ],
        ...art(u, 20),
      ]);
    },
  ],
  [15, (u) => send(u, [["catalog browse"], ...art(u, 10)])],
  [20, (u) => send(u, [["holdings"], ["collection sets"]])],
  [
    20,
    (u) => {
      const deck = pick(u.decks);
      send(u, [
        ["deck detail", { deck }],
        ["format checks", { deck }],
        ["deck cost", { deck }],
        ...art(u, 10),
      ]);
    },
  ],
  [
    10,
    (u) => {
      send(u, [["add cards", null, addCards(u)]]);
      send(u, [["holdings"], ["location tree"], ["undo"]]);
    },
  ],
  [5, (u) => send(u, [["trades"], ["loans"], ["inbox"]])],
];

function addCards(u) {
  const items = [
    ...new Set(Array.from({ length: 3 }, () => pick(u.editions))),
  ].map((edition_id) => ({ edition_id, quantity: "1" }));
  return { location_id: u.leaf, idempotency_key: uuid(), items };
}

function uuid() {
  const hex = Array.from(new Uint8Array(crypto.randomBytes(16)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export function collector() {
  const u = known(1 + ((__VU * 7) % 500));
  if (__ITER === 0) sleep(Math.random() * 8);
  if (Math.random() < OPEN_SHARE) openApp(u, Math.random() < COLD_SHARE);
  else {
    let roll = Math.random() * 100;
    const [, act] =
      ACTIONS.find(([weight]) => (roll -= weight) < 0) || ACTIONS[0];
    const started = Date.now();
    act(u);
    page.add(Date.now() - started);
  }
  if (Math.random() < 8 / 60) send(u, [["pulse"]]);
  sleep(4 + Math.random() * 8);
}

export function single() {
  const u = known(1 + ((__VU * 7) % 500));
  send(u, [
    [
      ROUTE,
      { deck: u.decks[0], printing: pick(u.printings), term: pick(TERMS) },
      ROUTE === "add cards"
        ? addCards(u)
        : ROUTE === "prices"
          ? { edition_ids: [...new Set(u.editions)].slice(0, 50) }
          : null,
    ],
  ]);
}

export function handleSummary({ metrics, state }) {
  const shape = (metric) =>
    metric && {
      count: metric.values.count,
      p50: Math.round(metric.values.med),
      p95: Math.round(metric.values["p(95)"]),
      p99: Math.round(metric.values["p(99)"]),
    };
  const seconds = state.testRunDurationMs / 1000;
  const routes = {};
  let requests = 0;
  for (const name in ROUTES) {
    const metric = metrics[`route_${name.replace(/ /g, "_")}`];
    if (!metric || !metric.values.count) continue;
    routes[name] = shape(metric);
    requests += metric.values.count;
  }
  return {
    stdout: JSON.stringify({
      action: shape(metrics.page_ms),
      open: shape(metrics.open_ms),
      request: shape(metrics.http_req_duration),
      requests_per_second: Math.round(requests / seconds),
      requests,
      failed: metrics.failed ? metrics.failed.values.count : 0,
      routes,
    }),
  };
}
