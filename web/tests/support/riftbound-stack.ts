// TEST ONLY. The spec-level stack for the web/tests/riftbound-connected*.spec.ts files: a disposable migrated Riftbound
// database, the Riftbound backend (app.riftbound_main), the real gateway and a dedicated vite.
//
// The gateway signs each signed-in collector's user id with Riftbound's key (ADR 0023, amendment 3), a key generated per
// run and held in memory only. Only the gateway and the backend receive it; the backend never receives the gateway's
// INTERNAL_AUTH_SECRET. `signIn` signs a new collector in for each call, so a test starts with an empty Collection.
//
// Diagnostics name only the phase and the process, never a URL, environment, cookie, header or child output.
import type { Page } from "@playwright/test";
import { execFileSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { retireOwnerSeat } from "./collectors";
import { canonicalDsn, DsnRejected } from "./riftbound-dsn";
import {
  riftboundPictures,
  type RiftboundPictures,
} from "./riftbound-pictures";
import { fakeSignIn } from "./sign-in";
import {
  NotVerificationDatabase,
  requireVerificationDatabase,
} from "./verification-database";
import {
  dropDatabase,
  launch,
  waitForServer,
} from "../../../auth/tests/support/servers";
import {
  freePort,
  PLACEHOLDER_CREDENTIALS,
} from "../../../auth/tests/support/oauth-gateway";

/** A gateway and its vite, at their own origin. */
export type Front = { origin: string; entry: string };
export type RiftboundStack = Front & {
  databaseUrl: string;
  /** What stands in for the picture host, on every page `signIn` signs a collector in on. */
  pictures: RiftboundPictures;
  /**
   * Signs a new collector in on `page` through the stack's gateway and returns their user id. Pages signed in earlier
   * keep their sessions, as other collectors. `next` is where the browser lands.
   */
  signIn(page: Page, next?: string): Promise<string>;
  /** Another gateway and vite in front of the same backend, started without Riftbound's key, which the gateway refuses. */
  withoutKey(): Promise<Front>;
  /** Another gateway and vite in front of the same Riftbound backend, for which Pokémon's API is stopped: nothing listens
   * where it is. The stack's sign-ins work there too, since cookies ignore the port. */
  withoutPokemon(): Promise<Front>;
  seed(
    name:
      | "empty"
      | "unaccepted"
      | "populated"
      | "versions"
      | "standard"
      | "standings"
      | "names"
      | "many"
  ): Record<string, string[]>;
  sql(statement: string): Promise<void>;
  /** Rows a read of the Riftbound database returns, with `$n` parameters. */
  query(
    statement: string,
    params?: unknown[]
  ): Promise<Record<string, unknown>[]>;
  stop(): Promise<void>;
};

class StackError extends Error {}
class TeardownError extends StackError {}
const fail = (phase: string, what: string) =>
  new StackError(`Riftbound stack: ${phase} failed (${what})`);

/** Only the named variables, so a child never sees another service's secrets. */
function only(
  keys: string[],
  extra: Record<string, string>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of keys)
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return { ...env, ...extra };
}
const BASE_KEYS = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"];
// What the gateway reads from this process and nothing else (auth/src/server.ts, auth.ts); Riftbound's key is the run's own.
// API_ORIGIN is the worker's own Pokémon backend, which shares the gateway's database, so Pokémon's pages load here too.
const GATEWAY_KEYS = [
  ...BASE_KEYS,
  "API_ORIGIN",
  "OWNER_EMAIL",
  "INTERNAL_AUTH_SECRET",
  "BETTER_AUTH_SECRET",
  "SIGNUP_MODE",
];

function exited(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null;
}

/** Stops a child and says so when it will not go: a SIGKILLed child that is still there after 3 s is a leak. */
async function terminate(child: ChildProcess) {
  if (exited(child) || child.pid === undefined) return; // never spawned: the start-up phase already reported it
  const gone = new Promise<void>((resolve) =>
    child.once("exit", () => resolve())
  );
  const within = (ms: number) =>
    Promise.race([
      gone.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
    ]);
  child.kill("SIGTERM");
  if (await within(5_000)) return;
  child.kill("SIGKILL");
  if (!(await within(3_000))) throw new Error("did not exit");
}

/** A child whose spawn failure is reported by its phase (the child exits at once), never as an unhandled 'error'. */
function started(child: ChildProcess): ChildProcess {
  child.on("error", () => undefined);
  return child;
}

type Cleanup = [name: string, run: () => Promise<void>];
/** Attempts every action, last first, and names the ones that failed. */
async function runAll(actions: Cleanup[]): Promise<string[]> {
  const failed: string[] = [];
  for (const [name, run] of [...actions].reverse()) {
    try {
      await run();
    } catch {
      failed.push(name);
    }
  }
  return failed;
}

/** Whether Riftbound's page may call this API path: its own API, or the read of the account's Friends (#1126). */
export const riftboundCalls = (path: string) =>
  path.startsWith("/api/riftbound/") || path === "/api/social/friends";

export async function startRiftboundStack(): Promise<RiftboundStack> {
  const cleanups: Cleanup[] = [];
  const defer = (name: string, fn: () => Promise<void>) =>
    void cleanups.push([name, fn]);
  let cleaned = false;
  // Runs every cleanup action once, then fails naming the phases that did not clean up (never why or with what).
  const cleanUp = async () => {
    if (cleaned) return;
    cleaned = true;
    const failed = await runAll(cleanups);
    if (failed.length)
      throw new TeardownError(
        `Riftbound stack: teardown failed (${failed.join(", ")})`
      );
  };
  try {
    let adminUrl: string;
    try {
      // Before any connection: the stack signs in against, and clears rate limits in, only the verification worker's own database.
      adminUrl = requireVerificationDatabase(process.env.DATABASE_URL);
    } catch (error) {
      if (error instanceof NotVerificationDatabase)
        throw new StackError(`Riftbound stack: ${error.message}`);
      throw fail("database", "unreadable address");
    }
    let adminDsn: string;
    try {
      adminDsn = canonicalDsn(adminUrl); // loopback, no query: nothing in it can retarget the connection
    } catch (error) {
      if (error instanceof DsnRejected) throw fail("database", error.message);
      throw fail("database", "unreadable address");
    }
    const adminPool = new Pool({ connectionString: adminDsn });
    defer("admin pool", () => adminPool.end());
    const name = "tcg_rb_" + randomUUID().replaceAll("-", "");
    try {
      await adminPool.query(`CREATE DATABASE "${name}"`);
    } catch (error) {
      if ((error as { code?: string }).code === "42501")
        throw new StackError(
          "Riftbound stack: the stack's database role cannot CREATE DATABASE"
        );
      throw fail("database", "CREATE DATABASE");
    }
    defer("DROP DATABASE", () => dropDatabase(adminPool, name));
    const databaseUrl = canonicalDsn(adminUrl, name);
    const directory = mkdtempSync(join(tmpdir(), "tcg-rb-"));
    defer("temp directory", async () =>
      rmSync(directory, { recursive: true, force: true })
    );
    const publicDir = join(directory, "public");

    try {
      execFileSync(".venv/bin/python", ["scripts/migrate_riftbound.py"], {
        env: only(BASE_KEYS, {
          RIFTBOUND_DATABASE_URL: databaseUrl,
          DATABASE_URL: "postgresql://unused.invalid/pokemon",
        }),
        stdio: "ignore",
      });
    } catch {
      throw fail("migration", "migrate_riftbound.py");
    }

    const secret = randomBytes(32).toString("hex");

    const ready = async (
      phase: string,
      children: ChildProcess[],
      url: string
    ) => {
      let response: Response | undefined;
      try {
        response = await waitForServer(children, url, (r) => r.ok);
      } catch {
        throw fail(phase, "process exited before it answered");
      }
      if (!response) throw fail(phase, "no answer within 30 s");
      await response.body?.cancel();
    };

    // Backend.
    const apiPort = await freePort();
    const backend = started(
      launch(
        ".venv/bin/uvicorn",
        [
          "app.riftbound_main:app",
          "--app-dir",
          "api",
          "--host",
          "127.0.0.1",
          "--port",
          String(apiPort),
          "--no-access-log",
        ],
        only(BASE_KEYS, {
          RIFTBOUND_DATABASE_URL: databaseUrl,
          RIFTBOUND_INTERNAL_AUTH_SECRET: secret,
          RIFTBOUND_PUBLIC_DIR: publicDir,
        })
      )
    );
    defer("backend process", () => terminate(backend));
    await ready("backend", [backend], `http://127.0.0.1:${apiPort}/api/health`);

    // Gateway and vite, restarted together with new ports once if either loses a port race.
    const gatewayEnvBase = {
      ...only(GATEWAY_KEYS, {}),
      ...PLACEHOLDER_CREDENTIALS,
      DATABASE_URL: adminDsn,
      AUTH_HOST: "127.0.0.1",
    };
    const front = async (
      riftboundKey: string | undefined,
      pokemon: Record<string, string> = {}
    ) => {
      const mine: Cleanup[] = [];
      try {
        const authPort = await freePort();
        const webPort = await freePort();
        const origin = `http://localhost:${webPort}`;
        const gateway = started(
          launch(
            "node",
            [
              "--import",
              "tsx",
              "--import",
              "./auth/testing/oauth-fake/preload.ts",
              "auth/src/server.ts",
            ],
            {
              ...gatewayEnvBase,
              ...pokemon,
              AUTH_PORT: String(authPort),
              PUBLIC_ORIGIN: origin,
              TEST_ORIGIN: origin,
              REVIEW_BROWSER_ORIGIN: origin,
              RIFTBOUND_API_ORIGIN: `http://127.0.0.1:${apiPort}`,
              ...(riftboundKey
                ? { RIFTBOUND_INTERNAL_AUTH_SECRET: riftboundKey }
                : {}),
              EMAIL_SIGN_IN: "off",
            }
          )
        );
        mine.push(["gateway process", () => terminate(gateway)]);
        await ready(
          "gateway",
          [gateway],
          `http://127.0.0.1:${authPort}/auth/session`
        );
        const cache = mkdtempSync(join(tmpdir(), "tcg-rb-vite-"));
        mine.push([
          "vite cache",
          async () => rmSync(cache, { recursive: true, force: true }),
        ]);
        const vite = started(
          launch(
            "node",
            [
              "node_modules/vite/bin/vite.js",
              "--config",
              "web/vite.config.ts",
              "--strictPort",
            ],
            only(BASE_KEYS, {
              WEB_PORT: String(webPort),
              AUTH_PORT: String(authPort),
              VITE_CACHE_DIR: join(cache, "vite-cache"),
            })
          )
        );
        mine.push(["vite process", () => terminate(vite)]);
        const entry = `${origin}/riftbound`;
        await ready("vite", [vite], entry);
        await ready(
          "vite",
          [vite],
          `${origin}/src/games/riftbound/connected/main.tsx`
        );
        return { origin, entry, stops: mine };
      } catch (error) {
        const failed = await runAll(mine);
        if (failed.length)
          throw new TeardownError(
            `${error instanceof StackError ? error.message : "Riftbound stack: start-up failed"}; Riftbound stack: teardown failed (${failed.join(", ")})`
          );
        throw error;
      }
    };
    let up: Awaited<ReturnType<typeof front>>;
    try {
      up = await front(secret);
    } catch (error) {
      if (error instanceof TeardownError) throw error; // a leftover child is not retried over
      up = await front(secret);
    }
    for (const [name, stop] of up.stops) defer(name, stop);

    const run = (args: string[], what: string) => {
      try {
        return execFileSync(".venv/bin/python", args, {
          env: only(BASE_KEYS, {
            PYTHONPATH: "api:api/tests",
            RIFTBOUND_DATABASE_URL: databaseUrl,
            RIFTBOUND_PUBLIC_DIR: publicDir,
          }),
          stdio: ["ignore", "pipe", "ignore"],
        }).toString();
      } catch {
        throw fail("seed", what);
      }
    };

    const pictures = riftboundPictures();
    return {
      origin: up.origin,
      entry: up.entry,
      databaseUrl,
      pictures,
      signIn: async (page, next) => {
        await pictures.install(page.context());
        await retireOwnerSeat(adminPool);
        await fakeSignIn(page, {
          origin: up.origin,
          next,
          sanitized: true,
          databaseUrl: adminDsn,
        });
        const session = await page.request.get(`${up.origin}/auth/session`);
        const { userId } = (await session.json()) as { userId?: string };
        if (!userId) throw fail("sign-in", "no session");
        return userId;
      },
      withoutKey: async () => {
        const keyless = await front(undefined);
        for (const [name, stop] of keyless.stops) defer(name, stop);
        return { origin: keyless.origin, entry: keyless.entry };
      },
      withoutPokemon: async () => {
        const alone = await front(secret, {
          API_ORIGIN: `http://127.0.0.1:${await freePort()}`,
        });
        for (const [name, stop] of alone.stops) defer(name, stop);
        return { origin: alone.origin, entry: alone.entry };
      },
      seed: (scenario) =>
        JSON.parse(
          run(
            [
              "api/tests/riftbound_catalog_seed.py",
              scenario,
              "--database",
              name,
            ],
            scenario
          )
        ).editions,
      sql: async (statement) => {
        const pool = new Pool({ connectionString: databaseUrl });
        try {
          await pool.query(statement);
        } finally {
          await pool.end();
        }
      },
      query: async (statement, params = []) => {
        const pool = new Pool({ connectionString: databaseUrl });
        try {
          return (await pool.query(statement, params)).rows;
        } finally {
          await pool.end();
        }
      },
      stop: cleanUp,
    };
  } catch (error) {
    try {
      await cleanUp();
    } catch (teardown) {
      const first =
        error instanceof StackError ? error.message : "Riftbound stack failed";
      throw new StackError(`${first}; ${(teardown as Error).message}`);
    }
    throw error;
  }
}
