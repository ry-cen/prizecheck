import { Client, Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { cookieHeader, type Jar } from "../testing/oauth-fake/walk";
import {
  OWNER,
  emailCodeSignIn,
  sessionOf,
  startGateway,
  type TestGateway,
} from "./support/oauth-gateway";
import { waitUntil } from "./support/servers";

// A PostgreSQL restart ends every session with the same error (57P01) and then refuses new ones for a while. These tests
// do that to the gateway's own database alone, so the shared test server never restarts.
const admin = new Pool({ connectionString: process.env.DATABASE_URL });
let gateway: TestGateway;
let database = "";
let jar: Jar;

const sessions = async (where = "") =>
  (
    await admin.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE datname=$1 AND backend_type='client backend' ${where}`,
      [database]
    )
  ).rows.length;
const endSessions = () =>
  admin.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND backend_type='client backend'",
    [database]
  );
const acceptSessions = (accept: boolean) =>
  admin.query(`ALTER DATABASE "${database}" ALLOW_CONNECTIONS ${accept}`);
const get = (path: string) =>
  fetch(gateway.base + path, { headers: { cookie: cookieHeader(jar) } });
const POOLS = ["Shared", "Budgeted lookup", "Signup gate"];
const allLost = () =>
  POOLS.every((pool) =>
    gateway.logs().includes(`${pool} pool connection lost`)
  );

beforeAll(async () => {
  gateway = await startGateway({
    env: { EMAIL_SIGN_IN: "on" },
  });
  database = new URL(gateway.databaseUrl).pathname.slice(1);
  gateway.pool.on("error", () => {}); // this process's own connections end too
  jar = await emailCodeSignIn(gateway, OWNER);
}, 60_000);

afterAll(async () => {
  await gateway?.stop();
  await admin.end();
});

it("stays up when PostgreSQL drops idle connections, answers 503 while it is away and recovers by itself", async () => {
  // Signing in used the shared and signup gate pools; this route uses the budgeted one.
  await get("/api/want-list/cost");
  await acceptSessions(false);
  try {
    await endSessions();
    expect(await waitUntil(allLost)).toBe(true);
    expect((await get("/auth/session")).status).toBe(503);
    expect((await get("/api/want-list/cost")).status).toBe(503);
  } finally {
    await acceptSessions(true);
  }
  expect((await sessionOf(gateway, jar)).signedIn).toBe(true);
  expect((await get("/api/want-list/cost")).status).toBe(200);
});

it("stays up when PostgreSQL drops a connection in the middle of a transaction", async () => {
  const holder = new Client({ connectionString: gateway.databaseUrl });
  holder.on("error", () => {});
  await holder.connect();
  // The gateway takes this lock inside the transaction that checks its send limits, so it waits there.
  await holder.query("SELECT pg_advisory_lock(914701)");
  const request = fetch(gateway.base + "/auth/request-code", {
    method: "POST",
    headers: { origin: gateway.base, "content-type": "application/json" },
    body: JSON.stringify({ email: OWNER }),
  });
  const deadline = performance.now() + 10_000;
  while (
    !(await sessions("AND wait_event='advisory'")) &&
    performance.now() < deadline
  );
  expect(await sessions("AND wait_event='advisory'")).toBe(1);
  await endSessions();
  await holder.end().catch(() => {});
  expect((await request).status).toBe(202);
  expect((await sessionOf(gateway, jar)).signedIn).toBe(true);
});

it("logs a lost connection by its error's name alone", () => {
  const lines = gateway
    .logs()
    .split("\n")
    .filter((line) => line.includes("connection lost"));
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines)
    expect(line).toMatch(
      /^(Shared|Budgeted lookup|Signup gate|Sign-in removal) pool connection lost \w+$/
    );
  expect(gateway.logs()).not.toContain("terminating connection");
  expect(gateway.logs()).not.toContain("postgres");
});
