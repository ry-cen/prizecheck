// Collector traffic for scripts/load_test.py; docs/operations/performance.md explains the model. USERS active collectors
// each do one thing every 8 seconds. What happens, who does it and which images are already cached follow a fixed
// schedule, so every step has the same mix and REPEAT only moves its starting point. New actions arrive on time even
// when earlier ones are slow, so a server that can't keep up shows it. ROUTE instead repeats one request with no pauses.
import http from "k6/http";
import crypto from "k6/crypto";
import exec from "k6/execution";
import { randomSeed } from "k6";
import { SharedArray } from "k6/data";
import { Counter, Trend } from "k6/metrics";

const ORIGIN = __ENV.ORIGIN;
const USERS = Number(__ENV.USERS || 10);
const DURATION = Number(__ENV.SECONDS || 45);
const ROUTE = __ENV.ROUTE;
const FILL = __ENV.FILL; // ask for every image the collectors use once, so nginx holds them all
const REPEAT = Number(__ENV.REPEAT || 1);
const SECONDS_PER_ACTION = 8;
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

// Each collector's Deck, Printing and Edition ids, and each image's version, written by scripts/load_test.py so no timed
// request has to look them up.
const COLLECTORS = new SharedArray("collectors", () => {
  const all = JSON.parse(open("/data/collectors.json"));
  return Object.keys(all).map((_, i) => all[i + 1]);
});
const IMAGES = new SharedArray("images", () =>
  FILL
    ? [...new Set(COLLECTORS.flatMap((c) => c.printings.map(String)))].map(
        (image) => image.split(",")
      )
    : []
);
const FILL_BATCH = 10;

const page = new Trend("page_ms", true);
const opened = new Trend("open_ms", true);
const succeeded = new Trend("ok_ms", true); // rejected requests answer quickly and would flatter the times
const sent = new Counter("sent");
const spoiled = new Counter("spoiled_actions"); // actions with at least one failed request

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
  art: "/api/art/{printing}/small?v={version}",
  prices: "/api/pokemon/prices/editions",
  "add cards": "/api/holdings/batch",
  health: "/api/health",
};
const STATUSES = ["0", "429", "500", "503", "other"]; // 0: no answer, or none within 30 seconds
const metricName = (name) => name.replace(/ /g, "_");
const trends = {};
const failures = {};
for (const name in ROUTES) {
  trends[name] = new Trend(`route_${metricName(name)}`, true);
  for (const status of STATUSES)
    failures[`${name} ${status}`] = new Counter(
      `failed_${metricName(name)}_${status}`
    );
}

export const options = {
  scenarios: {
    load: FILL
      ? {
          // 40 at once, below the 64 image requests the API admits
          executor: "shared-iterations",
          vus: 4,
          iterations: Math.ceil(IMAGES.length / FILL_BATCH) || 1,
          maxDuration: "15m",
          exec: "fill",
        }
      : ROUTE
        ? {
            executor: "constant-vus",
            vus: USERS,
            duration: `${DURATION}s`,
            exec: "single",
          }
        : {
            executor: "constant-arrival-rate",
            rate: USERS,
            timeUnit: `${SECONDS_PER_ACTION}s`,
            duration: `${DURATION}s`,
            preAllocatedVUs: USERS * 2,
            maxVUs: USERS * 6,
            exec: "collector",
            gracefulStop: "30s",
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
  sent.add(wanted.length);
  const responses = http.batch(
    wanted.map(([name, fill, body]) => {
      let url = ORIGIN + ROUTES[name];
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
    // 403 is the expected answer to the owner probe; 302 is a linked card image.
    const expected =
      name === "admin probe"
        ? 403
        : response.status === 302 && name === "art"
          ? 302
          : 200;
    if (response.status === expected) {
      trends[name].add(response.timings.duration);
      succeeded.add(response.timings.duration);
      return;
    }
    const status = String(response.status);
    failures[`${name} ${STATUSES.includes(status) ? status : "other"}`].add(1);
    broken = true;
  });
  return responses;
}

let broken = false;

const known = (n) => ({ headers: login(n), ...COLLECTORS[n - 1] });

const image = ([printing, version]) => ({ printing, version });

// A browser asks once for each address on a page, however often the page shows it.
function art(u, count) {
  const left = [...new Map(u.printings.map((p) => [p[0], p])).values()];
  const wanted = [];
  while (wanted.length < count && left.length) {
    const [chosen] = left.splice(Math.floor(Math.random() * left.length), 1);
    wanted.push(["art", image(chosen)]);
  }
  return wanted;
}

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

// A page's images, less those the browser already holds. An empty cache fetches them all. Collection, add and
// Trades actions fetch none, because opening the app loaded those cards. Otherwise the collector's own
// cards and the first Catalog page are cached, and half of a search's results are.
const ACTIONS = {
  open: openApp,
  search: (u, cold) => {
    send(u, [["catalog search", { term: pick(TERMS) }]]);
    send(u, [
      ["prices", null, { edition_ids: [...new Set(u.editions)].slice(0, 50) }],
      ...art(u, cold ? 20 : 10),
    ]);
  },
  browse: (u, cold) => send(u, [["catalog browse"], ...art(u, cold ? 10 : 0)]),
  collection: (u) => send(u, [["holdings"], ["collection sets"]]),
  deck: (u, cold) => {
    const deck = pick(u.decks);
    send(u, [
      ["deck detail", { deck }],
      ["format checks", { deck }],
      ["deck cost", { deck }],
      ...art(u, cold ? 10 : 0),
    ]);
  },
  add: (u) => {
    send(u, [["add cards", null, addCards(u)]]);
    send(u, [["holdings"], ["location tree"], ["undo"]]);
  },
  trade: (u) => send(u, [["trades"], ["loans"], ["inbox"]]),
};
// Twenty actions in a fixed order: one app open, six searches, four Collection pages, and so on.
const SCHEDULE =
  "search collection deck browse search add open collection search deck browse search collection trade search deck add browse collection search".split(
    " "
  );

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
  // 40 blocks is every pairing of an action with a kind of collector, twice.
  const i = exec.scenario.iterationInTest + (REPEAT - 1) * 20 * 13;
  const block = Math.floor(i / 20);
  randomSeed(i + 1);
  // Each block of 20 has 14 small, 5 medium and 1 large collection (seed.sql), and moves them on by 3.
  const u = known(1 + ((i * 7 + block * 3) % 500));
  // Three in ten browsers start empty. The slot is mixed in so every kind of action gets its share.
  const cold = [1, 4, 7].includes((block + i * 3) % 10);
  broken = false;
  const name = SCHEDULE[i % 20];
  const started = Date.now();
  ACTIONS[name](u, cold);
  if (name !== "open") page.add(Date.now() - started);
  if (broken) spoiled.add(1);
  if ([0, 8].includes(i % 15)) send(u, [["pulse"]]); // about once a minute each
}

export function single() {
  const u = known(1 + ((__VU * 7) % 500));
  send(u, [
    [
      ROUTE,
      { deck: u.decks[0], ...image(pick(u.printings)), term: pick(TERMS) },
      ROUTE === "add cards"
        ? addCards(u)
        : ROUTE === "prices"
          ? { edition_ids: [...new Set(u.editions)].slice(0, 50) }
          : null,
    ],
  ]);
}

export function fill() {
  const from = exec.scenario.iterationInTest * FILL_BATCH;
  const images = [];
  for (let i = from; i < Math.min(from + FILL_BATCH, IMAGES.length); i++)
    images.push(["art", image(IMAGES[i])]);
  send(known(1), images);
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
  const count = (name) => (metrics[name] ? metrics[name].values.count : 0);
  const failed = {};
  const routes = {};
  let requests = 0;
  for (const name in ROUTES) {
    const metric = metrics[`route_${metricName(name)}`];
    if (metric && metric.values.count) routes[name] = shape(metric);
    requests += metric ? metric.values.count : 0;
    for (const status of STATUSES) {
      const times = count(`failed_${metricName(name)}_${status}`);
      if (times) failed[`${name} ${status}`] = times;
      requests += times;
    }
  }
  return {
    stdout: JSON.stringify({
      action: shape(metrics.page_ms),
      open: shape(metrics.open_ms),
      request: shape(metrics.ok_ms),
      requests_per_second: Math.round(requests / seconds),
      requests,
      failed: Object.values(failed).reduce((sum, n) => sum + n, 0),
      failed_by: failed,
      spoiled_actions: count("spoiled_actions"),
      unfinished_requests: count("sent") - requests,
      unstarted_actions: count("dropped_iterations"),
      routes,
    }),
  };
}
