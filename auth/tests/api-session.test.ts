// @module-tag slow
// slow (process): the real gateway against a disposable PostgreSQL database, with the OAuth fake.
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  cookieHeader,
  walkSignIn,
  type Jar,
} from "../testing/oauth-fake/walk.js";
import {
  sessionOf,
  startGateway,
  type TestGateway,
} from "./support/oauth-gateway.js";

let gateway: TestGateway;
let jar: Jar;
let userId: string;
beforeAll(async () => {
  gateway = await startGateway();
}, 60_000);
afterAll(async () => gateway?.stop(), 30_000);
beforeEach(async () => {
  await gateway.pool.query(
    'DELETE FROM auth_rate_event; DELETE FROM auth_send_event; DELETE FROM "user"'
  );
  ({ jar } = await walkSignIn(gateway.base, "/auth/sign-in/google", "owner"));
  userId = (await sessionOf(gateway, jar)).userId!;
  gateway.apiRequests.length = 0;
});

// A plain route and a budgeted one, which looks sessions up on its own pool.
const ROUTES = ["/api/location-tree", "/api/want-list/cost"];
async function statuses(cookie = cookieHeader(jar)) {
  const found: number[] = [];
  for (const route of ROUTES) {
    const response = await fetch(gateway.base + route, { headers: { cookie } });
    await response.body?.cancel();
    found.push(response.status);
  }
  return found;
}
const left = async () =>
  (
    await gateway.pool.query(
      `SELECT extract(epoch FROM "expiresAt"-now())/86400 AS days FROM session`
    )
  ).rows.map((row) => Math.round(Number(row.days)));
const endsIn = (days: number) =>
  gateway.pool.query(
    `UPDATE session SET "expiresAt"=now()+make_interval(days=>$1)`,
    [days]
  );

it("signs the collector's own id on both kinds of route, and nobody's without a valid cookie", async () => {
  expect(await statuses()).toEqual([200, 200]);
  expect(
    gateway.apiRequests.map((request) => request.headers["x-internal-user"])
  ).toEqual([userId, userId]);
  expect(await statuses("")).toEqual([401, 401]);
  expect(await statuses("better-auth.session_token=forged")).toEqual([
    401, 401,
  ]);
  expect(gateway.apiRequests).toHaveLength(2);
});

it("refuses the next request after a sign-out, a removed session and a deleted account", async () => {
  const { rows } = await gateway.pool.query("SELECT * FROM session");
  expect(await statuses()).toEqual([200, 200]);
  await gateway.pool.query("DELETE FROM session");
  expect(await statuses()).toEqual([401, 401]);
  await gateway.pool.query(
    "INSERT INTO session SELECT * FROM json_populate_record(NULL::session, $1)",
    [JSON.stringify(rows[0])]
  );
  expect(await statuses()).toEqual([200, 200]);
  const cookie = cookieHeader(jar);
  const out = await fetch(gateway.base + "/auth/sign-out", {
    method: "POST",
    headers: {
      cookie,
      origin: gateway.base,
      "content-type": "application/json",
    },
    body: "{}",
  });
  expect(out.status).toBeLessThan(400);
  expect(await statuses(cookie)).toEqual([401, 401]);
  ({ jar } = await walkSignIn(gateway.base, "/auth/sign-in/google", "owner"));
  expect(await statuses()).toEqual([200, 200]);
  await gateway.pool.query('DELETE FROM "user"');
  expect(await statuses()).toEqual([401, 401]);
});

it("refuses and removes a session that is over, and extends one that is due", async () => {
  await endsIn(20);
  expect(await statuses()).toEqual([200, 200]);
  expect(await left()).toEqual([30]);
  await endsIn(-1);
  expect(await statuses()).toEqual([401, 401]);
  expect(await left()).toEqual([]);
});

it("never takes one collector for another, and signing one out leaves the other signed in", async () => {
  // Retire the first collector's provider identity, so the next sign-in makes another collector.
  await gateway.pool.query('UPDATE account SET "accountId"=gen_random_uuid()');
  await gateway.pool.query('UPDATE "user" SET email=$1', [
    "first@example.test",
  ]);
  const second = await walkSignIn(
    gateway.base,
    "/auth/sign-in/google",
    "owner"
  );
  const secondId = (await sessionOf(gateway, second.jar)).userId!;
  expect(secondId).not.toBe(userId);
  gateway.apiRequests.length = 0;
  for (let turn = 0; turn < 3; turn++) {
    expect(await statuses()).toEqual([200, 200]);
    expect(await statuses(cookieHeader(second.jar))).toEqual([200, 200]);
  }
  expect(
    gateway.apiRequests.map((request) => request.headers["x-internal-user"])
  ).toEqual([0, 1, 2].flatMap(() => [userId, userId, secondId, secondId]));
  await gateway.pool.query('DELETE FROM session WHERE "userId"=$1', [userId]);
  expect(await statuses()).toEqual([401, 401]);
  expect(await statuses(cookieHeader(second.jar))).toEqual([200, 200]);
});
