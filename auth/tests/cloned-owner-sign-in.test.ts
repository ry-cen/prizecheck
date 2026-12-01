import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { walkSignIn } from "../testing/oauth-fake/walk.js";
import {
  OWNER,
  accountsOf,
  emailCodeSignIn,
  sessionOf,
  startGateway,
  type TestGateway,
} from "./support/oauth-gateway.js";

// A dev database cloned from production keeps the owner's user id, email and owner_binding row, and carries no account, session or
// verification row, so the owner signs in again with the email code or with the provider they use. Every other cloned user has a
// placeholder address that cannot receive mail or be a provider's verified address. All data here is synthetic.
let gateway: TestGateway;
const kept = randomUUID();
const other = randomUUID();
const placeholder = `${other}@staging.invalid`;
const q = (text: string, values: unknown[] = []) =>
  gateway.pool.query(text, values);

beforeAll(async () => {
  gateway = await startGateway({ env: { EMAIL_SIGN_IN: "on" } });
  await q(
    'INSERT INTO "user"(id, name, email, "emailVerified") VALUES ($1, $2, $3, true), ($4, $5, $6, true)',
    [kept, "Kept owner", OWNER, other, "Cloned user", placeholder]
  );
  await q("INSERT INTO owner_binding(user_id) VALUES ($1)", [kept]);
}, 60_000);
afterAll(() => gateway?.stop(), 30_000);

it("starts from a clone with no account, session or verification row", async () => {
  for (const table of ["account", "session", "verification"])
    expect(
      (await q(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n
    ).toBe(0);
});

it("signs the owner in to the kept user with an email code", async () => {
  const jar = await emailCodeSignIn(gateway, OWNER);
  expect((await sessionOf(gateway, jar)).userId).toBe(kept);
  expect((await q('SELECT count(*)::int AS n FROM "user"')).rows[0].n).toBe(2);
});

it("signs the owner in to the kept user through Google at the same verified address", async () => {
  const walk = await walkSignIn(gateway.base, "/auth/sign-in/google", "owner");
  expect(walk.location).toBe("/collection");
  expect((await sessionOf(gateway, walk.jar)).userId).toBe(kept);
  expect(
    (await accountsOf(gateway, kept)).map((account) => account.providerId)
  ).toEqual(["google"]);
  expect((await q('SELECT count(*)::int AS n FROM "user"')).rows[0].n).toBe(2);
});

it("gives a cloned user's placeholder address no sign-in and creates no account", async () => {
  await expect(emailCodeSignIn(gateway, placeholder)).rejects.toThrow();
  expect(await accountsOf(gateway, other)).toEqual([]);
  expect(
    (
      await q('SELECT count(*)::int AS n FROM session WHERE "userId"=$1', [
        other,
      ])
    ).rows[0].n
  ).toBe(0);
});

it("refuses a provider whose verified address is not the owner's, as the owner-only refusal", async () => {
  const before = (await q("SELECT count(*)::int AS n FROM account")).rows[0].n;
  const walk = await walkSignIn(
    gateway.base,
    "/auth/sign-in/google",
    "different-email"
  );
  expect(walk.location).toBe(
    "/sign-in?provider=google&error=sign_in_unavailable&error_description=sign_in_unavailable"
  );
  expect((await q("SELECT count(*)::int AS n FROM account")).rows[0].n).toBe(
    before
  );
  expect((await q('SELECT count(*)::int AS n FROM "user"')).rows[0].n).toBe(2);
});
