import { afterAll, beforeAll, expect, it } from "vitest";
import {
  walkSignIn,
  cookieHeader,
  type Jar,
} from "../testing/oauth-fake/walk.js";
import {
  accountsOf,
  sessionOf,
  startGateway,
  type TestGateway,
} from "./support/oauth-gateway.js";

// Where a Connect started in Riftbound's Settings returns (#944), through the real gateway with Riftbound on and the
// OAuth test fake. The owner signs in with Google first; the tests run in order on that account.
let gateway: TestGateway;
let jar: Jar;
let owner = "";
beforeAll(async () => {
  gateway = await startGateway({
    env: {
      RIFTBOUND_API_ORIGIN: "http://127.0.0.1:9",
      RIFTBOUND_INTERNAL_AUTH_SECRET: "oauth-sign-ins-riftbound-test-key-0001",
    },
  });
  const walk = await walkSignIn(gateway.base, "/auth/sign-in/google", "owner");
  jar = walk.jar;
  owner = (await sessionOf(gateway, jar)).userId!;
}, 60_000);
afterAll(() => gateway?.stop(), 30_000);

const RIFTBOUND = "/riftbound?settings=sign-ins";
const POKEMON = "/settings/sign-ins";
const START = "/auth/link/discord?game=riftbound";
const link = (start: string, identity: string) =>
  walkSignIn(gateway.base, start, identity, jar);
/** A start the gateway refuses itself: where it sends the browser. */
const refused = async (headers: Record<string, string>) => {
  const response = await fetch(gateway.base + START, {
    redirect: "manual",
    headers,
  });
  expect(response.status).toBe(302);
  return response.headers.get("location");
};
const providersOf = async () =>
  (await accountsOf(gateway, owner)).map((account) => account.providerId);
const setSessionAge = (age: string) =>
  gateway.pool.query(
    `UPDATE session SET "createdAt"=now()-$2::interval WHERE "userId"=$1`,
    [owner, age]
  );

it("returns a cancelled consent to Riftbound's Settings, linking nothing", async () => {
  const walk = await link(START, "cancel");
  expect(walk.location).toBe(
    `${RIFTBOUND}&provider=discord&error=access_denied`
  );
  expect(await providersOf()).toEqual(["google"]);
});

it("returns a sign-in another collector holds to Riftbound's Settings, without naming them", async () => {
  await gateway.pool.query(
    `INSERT INTO "user"(id, name, email, "emailVerified") VALUES ('other-collector', 'Other', 'other.collector@example.test', true)`
  );
  await gateway.pool.query(
    `INSERT INTO account(id, "accountId", "providerId", "userId", "updatedAt") VALUES ('other-discord', '100000000000000003', 'discord', 'other-collector', now())`
  );
  const walk = await link(START, "newcomer");
  const location = new URL(walk.location!, gateway.base);
  expect(location.origin).toBe(gateway.base);
  expect(location.pathname).toBe("/riftbound");
  expect(location.searchParams.getAll("settings")).toEqual(["sign-ins"]);
  expect(location.searchParams.getAll("provider")).toEqual(["discord"]);
  expect(location.searchParams.getAll("error")).toEqual([
    "account_already_linked_to_different_user",
  ]);
  expect(walk.location).not.toMatch(/other|newcomer/i);
  expect(await providersOf()).toEqual(["google"]);
});

it("returns a stale session, a start from another site and too many starts to Riftbound's Settings", async () => {
  const cookie = cookieHeader(jar);
  try {
    await setSessionAge("24 hours 1 minute");
    expect(await refused({ cookie })).toBe(
      `${RIFTBOUND}&provider=discord&error=recent_sign_in_required`
    );
  } finally {
    await setSessionAge("0 seconds");
  }
  expect(await refused({ cookie, "sec-fetch-site": "cross-site" })).toBe(
    `${RIFTBOUND}&provider=discord&error=cross_site_request`
  );
  const { rows } = await gateway.pool.query(
    "SELECT ip_key FROM auth_rate_event WHERE kind='start' LIMIT 1"
  );
  try {
    await gateway.pool.query(
      "INSERT INTO auth_rate_event(kind,ip_key) SELECT 'start',$1 FROM generate_series(1,60)",
      [rows[0].ip_key]
    );
    expect(await refused({ cookie })).toBe(
      `${RIFTBOUND}&provider=discord&error=too_many_sign_ups`
    );
  } finally {
    await gateway.pool.query("DELETE FROM auth_rate_event");
  }
});

it("asks for a sign-in without a session, which comes back to Riftbound's Settings", async () => {
  const signIn = await refused({});
  expect(signIn).toBe("/sign-in?next=%2Friftbound%3Fsettings%3Dsign-ins");
  const walk = await walkSignIn(
    gateway.base,
    `/auth/sign-in/google${new URL(signIn!, gateway.base).search}`,
    "owner"
  );
  expect(walk.location).toBe(RIFTBOUND);
});

it.each([
  "game=https://evil.example",
  "game=//evil.example",
  "game=RIFTBOUND",
  "game=__proto__",
  "game=riftbound&game=https://evil.example",
  "next=/riftbound&callbackURL=https://evil.example&errorCallbackURL=//evil.example",
])("returns to Pokémon's page for ?%s", async (query) => {
  const walk = await link(`/auth/link/discord?${query}`, "cancel");
  expect(walk.location).toBe(`${POKEMON}?provider=discord&error=access_denied`);
});

it("links the provider and returns to the game that asked, ignoring any address beside it", async () => {
  const riftbound = await link(
    `${START}&next=https://evil.example&callbackURL=//evil.example`,
    "different-email"
  );
  expect(riftbound.location).toBe(RIFTBOUND);
  expect(await providersOf()).toEqual(["discord", "google"]);
  // Connecting the same account again succeeds.
  const pokemon = await link(
    "/auth/link/discord?callbackURL=https://evil.example",
    "different-email"
  );
  expect(pokemon.location).toBe(POKEMON);
});
