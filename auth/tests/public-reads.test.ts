import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { PublicReadLimiter } from "../src/publicReads.js";
import { launch, serverReady, waitUntil } from "./support/servers";

describe("public read abuse boundary", () => {
  /** Whether each address gets a read, in order, from one limiter at one moment. */
  const reads = (limiter: PublicReadLimiter, addresses: string[]) =>
    addresses.map((address) => limiter.take(address, 0));

  it("limits one visitor, preserves other visitors, and expires the window", () => {
    const limiter = new PublicReadLimiter(2, 2);
    expect(limiter.take("192.0.2.1", 0)).toBe(true);
    expect(limiter.take("192.0.2.1", 0)).toBe(true);
    expect(limiter.take("192.0.2.1", 1)).toBe(false);
    expect(limiter.take("192.0.2.2", 1)).toBe(true);
    expect(limiter.take("192.0.2.1", 60_000)).toBe(true);
    expect(limiter.retryAfter(60_001)).toBe(60);
  });

  it("counts an IPv6 /64 as one visitor, and the next /64 and each IPv4 address apart", () => {
    expect(
      reads(new PublicReadLimiter(2), [
        "2001:db8:1:2::1",
        "2001:db8:1:2:abcd:1:2:3",
        "2001:db8:1:2::2",
        "2001:db8:1:3::1",
        "192.0.2.1",
        "192.0.2.2",
      ])
    ).toEqual([true, true, false, true, true, true]);
  });

  it.each([
    [
      "2001:db8:0:2::a",
      "2001:0DB8:0000:0002:0000:0000:0000:000A",
      "2001:db8::2:0:0:0:a",
      "2001:db8:0:2::0.0.0.10",
      "2001:db8:0:2::a%eth0",
    ],
    [
      "203.0.113.5",
      "::ffff:203.0.113.5",
      "::FFFF:203.0.113.5",
      "::ffff:cb00:7105",
      "0:0:0:0:0:ffff:203.0.113.5",
      "0000:0000:0000:0000:0000:ffff:cb00:7105",
      "::ffff:203.0.113.5%eth0",
      "::ffff:0:203.0.113.5",
      "64:ff9b::203.0.113.5",
      "::203.0.113.5",
    ],
  ])("counts every spelling of %s as one visitor", (...spellings) => {
    for (const first of spellings)
      for (const second of spellings)
        expect([
          first,
          second,
          ...reads(new PublicReadLimiter(1), [first, second]),
        ]).toEqual([first, second, true, false]);
  });

  it.each(["::ffff:", "::ffff:0:", "64:ff9b::", "::"])(
    "counts IPv4 addresses written after %s apart",
    (prefix) => {
      const addresses = [
        "203.0.113.5",
        "203.0.113.6",
        "198.51.100.5",
        "10.0.0.0",
      ];
      expect(
        reads(
          new PublicReadLimiter(1),
          addresses.map((address) => prefix + address)
        )
      ).toEqual([true, true, true, true]);
    }
  );

  it("lets new visitors read when every place is taken, and still refuses one over the limit", () => {
    const limiter = new PublicReadLimiter(20, 10);
    const over = "198.51.100.1";
    expect(reads(limiter, Array(21).fill(over))).toEqual([
      ...Array(20).fill(true),
      false,
    ]);
    for (let visitor = 0; visitor < 100; visitor++)
      expect(limiter.take(`192.0.2.${visitor}`, 0)).toBe(true);
    expect(limiter.take(over, 0)).toBe(false);
  });

  it("keeps count of no more visitors than it has places for", () => {
    // Three places of two reads: a limiter that kept every visitor would allow all 100.
    const allowed = reads(
      new PublicReadLimiter(2, 3),
      Array.from({ length: 100 }, (_, visitor) => `192.0.2.${visitor}`)
    ).filter(Boolean);
    expect(allowed).toHaveLength(6);
  });

  it("starts every count again in a new minute, after a quiet minute and a busy one", () => {
    const limiter = new PublicReadLimiter(3, 2);
    const visitors = ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"];
    expect(reads(limiter, visitors.slice(0, 2))).toEqual([true, true]);
    for (const minute of [60_000, 120_000]) {
      const allowed = [...visitors, ...visitors].map((address) =>
        limiter.take(address, minute)
      );
      // Two places of three reads.
      expect(allowed).toEqual([
        ...Array(6).fill(true),
        ...Array(2).fill(false),
      ]);
    }
  });

  it("never allows a visitor more than the limit, and refuses early only by the crowd's share of a place", () => {
    const limit = 12;
    const places = 20;
    const limiter = new PublicReadLimiter(limit, places);
    const allowed = new Map<string, number>();
    let total = 0;
    let refused = 0;
    let seed = 1;
    for (let read = 0; read < 5_000; read++) {
      seed = (seed * 48_271) % 2_147_483_647;
      // Squaring favours the low numbers: a few busy visitors among many quiet ones.
      const address = `192.0.2.${Math.floor((seed / 2_147_483_647) ** 2 * 200)}`;
      const before = allowed.get(address) ?? 0;
      if (limiter.take(address, 0)) {
        expect(before).toBeLessThan(limit);
        allowed.set(address, before + 1);
        total++;
      } else {
        expect(before + total / places).toBeGreaterThanOrEqual(limit);
        refused++;
      }
    }
    expect(refused).toBeGreaterThan(0);
    expect(allowed.size).toBeGreaterThan(places);
  });
});

describe("public catalog records rebuild", () => {
  // slow (process): rebuilds the records through real API and auth server processes. The timeout covers serverReady's
  // 30 s deadline plus the rebuild on a loaded host.
  it(
    "restores lost records from PostgreSQL without touching discovery or waking a database for anonymous reads",
    { tags: ["slow"], timeout: 60_000 },
    async () => {
      const database = new Pool({ connectionString: process.env.DATABASE_URL });
      // A counting listener stands in for PostgreSQL behind the anonymous read path: every connection is a wakeup.
      let wakeups = 0;
      const counter: Server = createServer((socket) => {
        wakeups++;
        socket.destroy();
      });
      const listen = (server: Server) =>
        new Promise<number>((resolve) =>
          server.listen(0, "127.0.0.1", () =>
            resolve((server.address() as { port: number }).port)
          )
        );
      const freePort = async () => {
        const probe = createServer();
        const port = await listen(probe);
        await new Promise((resolve) => probe.close(resolve));
        return port;
      };
      const directory = mkdtempSync(join(tmpdir(), "public-catalog-rebuild-"));
      const records = join(directory, "records");
      const children: ChildProcess[] = [];
      const created = { identity: "", printing: "", edition: "" };
      const python = (script: string, extra: Record<string, string> = {}) =>
        spawnSync(".venv/bin/python", [script], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PUBLIC_PROJECTION_DIR: directory,
            PUBLIC_PROJECTION_ADAPTER: "filesystem",
            ...extra,
          },
          encoding: "utf8",
        });
      const readRecords = (printingRef: string, editionRef: string) =>
        JSON.parse(
          execFileSync(
            ".venv/bin/python",
            [
              "-c",
              `import json, time
from app.core.publications.public_projection import public_record_store
from app.core.publications.public_records import catalog_edition_key, catalog_printing_key, quarantine_key
keys = [catalog_printing_key('${printingRef}'), catalog_edition_key('${editionRef}'), quarantine_key('${editionRef}')]
rows = public_record_store().read_records(keys, deadline=time.monotonic() + 5).records
print(json.dumps([rows[k].value for k in keys]))`,
            ],
            {
              cwd: process.cwd(),
              env: {
                ...process.env,
                PUBLIC_PROJECTION_DIR: directory,
                PUBLIC_PROJECTION_ADAPTER: "filesystem",
                PYTHONPATH: "api",
              },
              encoding: "utf8",
            }
          )
        );
      try {
        // A manual Printing and Edition, seeded with SQL: triggers give them reviewed-state rows and enqueue them.
        created.identity = (
          await database.query(
            "INSERT INTO catalog_identity(identity_key,display_name) VALUES ($1,'Gateway Rebuild Card') RETURNING id",
            [`gateway-rebuild-${Date.now()}`]
          )
        ).rows[0].id;
        const printing = (
          await database.query(
            "INSERT INTO catalog_printing(source,identity_id) VALUES ('manual',$1) RETURNING id,public_ref",
            [created.identity]
          )
        ).rows[0];
        created.printing = printing.id;
        await database.query(
          "INSERT INTO catalog_printing_display(printing_id,display_name,set_id,set_name,collector_number) VALUES ($1,'Gateway Rebuild Card','gw','Gateway Set','7')",
          [printing.id]
        );
        const edition = (
          await database.query(
            `INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor) VALUES ($1,'normal','{"finish":"normal"}') RETURNING id,public_ref`,
            [printing.id]
          )
        ).rows[0];
        created.edition = edition.id;

        // Published Deck projection with enough Listed decks for a real discovery cursor.
        const snapshot = {
          title: "Rebuild boundary deck",
          published_at: "2026-01-02T03:04:05Z",
          version: 1,
          total: "3",
          identities: [
            {
              name: "Pikachu",
              quantity: "3",
              editions: [
                {
                  set_id: "base",
                  set_name: "Base Set",
                  collector_number: "25",
                  variant: { label: "Unspecified Variant" },
                  image_url: null,
                  quantity: "3",
                  edition_ref: "a".repeat(48),
                  printing_ref: "b".repeat(48),
                },
              ],
            },
          ],
          checks: {
            size_status: "short",
            shortage: "57",
            excess: "0",
            identities: [
              { name: "Pikachu", quantity: "3", status: "within_limit" },
            ],
          },
        };
        const token = "R".repeat(32);
        const listed = Object.fromEntries(
          Array.from({ length: 31 }, (_, index) => [
            `M${String(index).padStart(31, "0")}`,
            {
              visibility: "listed",
              snapshot: {
                ...snapshot,
                title: `Listed ${index}`,
                published_at: `2026-02-01T00:00:${String(index).padStart(2, "0")}Z`,
              },
            },
          ])
        );
        const projection = join(directory, "current.json");
        writeFileSync(
          projection,
          JSON.stringify({
            format: 1,
            revision: 0,
            decks: { [token]: { visibility: "unlisted", snapshot }, ...listed },
          })
        );

        // Discover lists only decks legal in their Target Format (#182). These snapshots have no format records, so
        // the API loads the CI-only fixture that lists them anyway (api/tests/catalog_process_fixture).
        const exempt = join(directory, "exempt");
        mkdirSync(join(exempt, "discover-exempt"), { recursive: true });
        for (const listedToken of Object.keys(listed))
          writeFileSync(join(exempt, "discover-exempt", listedToken), "");

        // The anonymous read path points at the counting listener, never at PostgreSQL.
        const databasePort = await listen(counter);
        const apiPort = await freePort();
        const gatewayPort = await freePort();
        const isolated = {
          ...process.env,
          DATABASE_URL: `postgresql://nobody:nobody@127.0.0.1:${databasePort}/none`,
          PUBLIC_PROJECTION_DIR: directory,
          PUBLIC_PROJECTION_ADAPTER: "filesystem",
        };
        children.push(
          launch(
            ".venv/bin/uvicorn",
            [
              "app.main:app",
              "--app-dir",
              "api",
              "--host",
              "127.0.0.1",
              "--port",
              String(apiPort),
              "--no-access-log",
            ],
            {
              // Only the publish gate fixture: not the catalog fixture the same directory carries.
              ...Object.fromEntries(
                Object.entries(isolated).filter(
                  ([key]) => key !== "CATALOG_PROCESS_FIXTURE_DIR"
                )
              ),
              PYTHONPATH:
                join(process.cwd(), "api/tests/catalog_process_fixture") +
                ":" +
                join(process.cwd(), "api"),
              PUBLISH_GATE_EXEMPT_DIR: exempt,
            }
          ),
          launch("node", ["--import", "tsx", "auth/src/server.ts"], {
            ...isolated,
            AUTH_PORT: String(gatewayPort),
            API_ORIGIN: `http://127.0.0.1:${apiPort}`,
          })
        );
        const gateway = `http://127.0.0.1:${gatewayPort}`;
        // The gateway usually listens before the API does and answers 503 until it can reach it.
        await serverReady(
          children,
          gateway + "/api/public/discovery",
          (response) => response.status === 200
        );
        const read = (path: string) => fetch(gateway + path);

        // Create the records store and publish: the values reflect reviewed state, not a bare allowlist copy.
        expect(python("scripts/init_public_records.py").status).toBe(0);
        const first = python("scripts/backfill_public_catalog.py");
        expect(first.status).toBe(0);
        const published = readRecords(printing.public_ref, edition.public_ref);
        expect(Object.keys(published[0]).sort()).toEqual([
          "collector_number",
          "image_url",
          "live",
          "name",
          "printing_ref",
          "revision",
          "set_id",
          "set_name",
        ]);
        expect(published[0].live).toMatchObject({
          state: "unsupported",
          identity: null,
        });
        expect(Object.keys(published[1]).sort()).toEqual([
          "descriptor",
          "edition_ref",
          "marketplace",
          "printing_ref",
          "revision",
        ]);
        expect(published[1].marketplace).toMatchObject({
          state: "unverified",
          product_id: null,
          quote_lookup: null,
        });
        expect(published[2]).toMatchObject({
          edition_ref: edition.public_ref,
          state: "clear",
        });

        const baseline = wakeups;
        const before = {
          projection: readFileSync(projection, "utf8"),
          deck: await (await read(`/api/public/decks/${token}`)).text(),
          page: await (await read("/api/public/discovery")).json(),
        };
        expect(before.page.decks).toHaveLength(30);
        expect(before.page.next_cursor).toBeTruthy();

        // Durable loss of the records directory: the rebuild refuses to invent a store.
        renameSync(records, records + ".away");
        const refused = python("scripts/backfill_public_catalog.py");
        expect(refused.status).toBe(1);
        expect(refused.stderr).not.toContain("Traceback");
        expect(existsSync(records)).toBe(false);
        // Deck reads do not depend on the records store (Discover now reads its format facts and quotes there, #182).
        expect((await read(`/api/public/decks/${token}`)).status).toBe(200);

        // Recovery: initialize an empty store, rebuild from PostgreSQL, values return.
        expect(python("scripts/init_public_records.py").status).toBe(0);
        const rebuilt = python("scripts/backfill_public_catalog.py");
        expect(rebuilt.status).toBe(0);
        expect(rebuilt.stdout).toContain("rebuilt");
        expect(readRecords(printing.public_ref, edition.public_ref)).toEqual(
          published
        );

        // Nothing about Published Decks or discovery moved, and no anonymous read woke a database.
        expect(readFileSync(projection, "utf8")).toBe(before.projection);
        expect(await (await read(`/api/public/decks/${token}`)).text()).toBe(
          before.deck
        );
        const after = await (await read("/api/public/discovery")).json();
        expect(after.revision).toBe(before.page.revision);
        expect(after).toEqual(before.page);
        const next = await read(
          `/api/public/discovery?cursor=${encodeURIComponent(before.page.next_cursor)}`
        );
        expect(next.status).toBe(200);
        expect((await next.json()).decks).toHaveLength(1);
        expect(wakeups).toBe(baseline);
        // Control: a private route does wake the database, so the counter is live.
        await fetch(`http://127.0.0.1:${apiPort}/api/locations`);
        // The API counts the request in the background, after the response.
        expect(await waitUntil(() => wakeups > baseline)).toBe(true);
      } finally {
        for (const child of children) {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill();
            await new Promise((resolve) => child.once("exit", resolve));
          }
        }
        await new Promise((resolve) => counter.close(resolve));
        rmSync(directory, { recursive: true, force: true });
        if (created.edition)
          await database.query(
            "DELETE FROM catalog_public_outbox WHERE target_id = ANY($1::uuid[])",
            [[created.edition, created.printing]]
          );
        if (created.edition)
          await database.query("DELETE FROM catalog_edition WHERE id = $1", [
            created.edition,
          ]);
        if (created.printing)
          await database.query("DELETE FROM catalog_printing WHERE id = $1", [
            created.printing,
          ]);
        if (created.identity)
          await database.query("DELETE FROM catalog_identity WHERE id = $1", [
            created.identity,
          ]);
        await database.end();
      }
    }
  );
});

describe("a Published Riftbound Deck, signed out", () => {
  // slow (process): both games' real APIs behind the real gateway. Only the session lookup is a stub, so that a valid cookie
  // exists; both APIs' databases are a counting listener.
  it(
    "is answered from its public files alone, the same for every cookie, never by Pokémon, and never logged",
    { tags: ["slow"], timeout: 90_000 },
    async () => {
      let wakeups = 0;
      const counter: Server = createServer((socket) => {
        wakeups++;
        socket.destroy();
      });
      const listen = (server: Server) =>
        new Promise<number>((resolve) =>
          server.listen(0, "127.0.0.1", () =>
            resolve((server.address() as { port: number }).port)
          )
        );
      const freePort = async () => {
        const probe = createServer();
        const port = await listen(probe);
        await new Promise((resolve) => probe.close(resolve));
        return port;
      };
      const directory = mkdtempSync(join(tmpdir(), "riftbound-public-"));
      const folder = join(directory, "riftbound");
      const pokemonFolder = join(directory, "pokemon");
      const replace = (at: string, name: string, value: unknown) => {
        writeFileSync(join(directory, "pending"), JSON.stringify(value));
        renameSync(join(directory, "pending"), join(at, name));
      };
      const children: ChildProcess[] = [];
      const logs = join(directory, "logs");
      const riftboundToken = "R".repeat(32);
      const pokemonToken = "P".repeat(32);
      const printing = "b".repeat(48);
      const edition = "a".repeat(48);
      const riftboundDecks = {
        format: 1,
        revision: 1,
        decks: {
          [riftboundToken]: {
            visibility: "unlisted",
            snapshot: {
              game: "riftbound",
              title: "Boundary deck",
              version: 1,
              published_at: "2026-12-22T00:00:00Z",
              target_format: "standard",
              total: "3",
              cards: [
                {
                  name: "Synthetic Unit",
                  set_name: "Synthetic Set",
                  set_code: "SYN",
                  collector_number: "001/100",
                  finish: "normal",
                  card_types: ["Unit"],
                  domains: ["Fury"],
                  quantity: "3",
                  position: 0,
                  edition_ref: edition,
                  printing_ref: printing,
                },
              ],
            },
          },
        },
      };
      const cards = {
        format: 1,
        generation: "0".repeat(64),
        enabled: true,
        pictures: true,
        cards: {},
        printings: {
          [printing]: {
            card: "synthetic unit",
            held: false,
            product_id: "652798",
          },
        },
        editions: {
          [edition]: {
            printing_ref: printing,
            finish: "normal",
            amount: "0.07",
          },
        },
      };
      const pokemonDecks = {
        format: 1,
        revision: 1,
        decks: {
          [pokemonToken]: {
            visibility: "unlisted",
            snapshot: {
              title: "Pokémon deck",
              published_at: "2026-01-02T03:04:05Z",
              version: 1,
              total: "0",
              identities: [],
              checks: {
                size_status: "short",
                shortage: "60",
                excess: "0",
                identities: [],
              },
            },
          },
        },
      };
      try {
        mkdirSync(folder);
        mkdirSync(pokemonFolder);
        replace(folder, "current.json", riftboundDecks);
        replace(folder, "cards.json", cards);
        replace(pokemonFolder, "current.json", pokemonDecks);
        const databasePort = await listen(counter);
        const database = `postgresql://nobody:nobody@127.0.0.1:${databasePort}/none`;
        const [riftboundPort, pokemonPort, gatewayPort] = [
          await freePort(),
          await freePort(),
          await freePort(),
        ];
        const key = "public-reads-test-riftbound-key-00000001";
        const env = {
          ...process.env,
          DATABASE_URL: database,
          OWNER_EMAIL: "owner@example.test",
          INTERNAL_AUTH_SECRET: "public-reads-test-internal-secret-0001",
          BETTER_AUTH_SECRET: "public-reads-test-better-auth-secret-01",
          PUBLIC_PROJECTION_ADAPTER: "filesystem",
        };
        // One shell for each server, so everything it prints lands in one file.
        const serve = (command: string, at: NodeJS.ProcessEnv) => {
          const child = launch(
            "sh",
            ["-c", `exec ${command} >> "$LOG_FILE" 2>&1`],
            { ...at, LOG_FILE: logs }
          );
          children.push(child);
        };
        const uvicorn = (app: string, port: number) =>
          `.venv/bin/uvicorn ${app} --app-dir api --host 127.0.0.1 --port ${port} --no-access-log`;
        serve(uvicorn("app.riftbound_main:app", riftboundPort), {
          ...env,
          DATABASE_URL: undefined,
          INTERNAL_AUTH_SECRET: undefined,
          PUBLIC_PROJECTION_DIR: undefined,
          RIFTBOUND_DATABASE_URL: database,
          RIFTBOUND_INTERNAL_AUTH_SECRET: key,
          RIFTBOUND_PUBLIC_DIR: folder,
        });
        serve(uvicorn("app.main:app", pokemonPort), {
          ...env,
          PUBLIC_PROJECTION_DIR: pokemonFolder,
        });
        serve(
          "node --import tsx --import ./auth/tests/support/riftbound-gateway.mjs auth/src/server.ts",
          {
            ...env,
            AUTH_PORT: String(gatewayPort),
            API_ORIGIN: `http://127.0.0.1:${pokemonPort}`,
            RIFTBOUND_API_ORIGIN: `http://127.0.0.1:${riftboundPort}`,
            RIFTBOUND_INTERNAL_AUTH_SECRET: key,
          }
        );
        const gateway = `http://127.0.0.1:${gatewayPort}`;
        await Promise.all([
          serverReady(children, `http://127.0.0.1:${riftboundPort}/api/health`),
          serverReady(children, `http://127.0.0.1:${pokemonPort}/api/health`),
          serverReady(children, `${gateway}/auth/methods`),
        ]);
        const started = wakeups;

        const deck = `/api/riftbound/public/decks/${riftboundToken}`;
        const picture = `/api/riftbound/public/art/${printing}/small`;
        const routes = [
          deck,
          `${deck}/versions/1/format-checks`,
          `${deck}/versions/1/cost`,
          picture,
        ];
        const ask = async (path: string, cookie?: string) => {
          const response = await fetch(gateway + path, {
            redirect: "manual",
            headers: cookie ? { cookie } : {},
          });
          const headers = [...response.headers].filter(
            ([name]) => name !== "date"
          );
          return {
            status: response.status,
            headers: JSON.stringify(headers),
            location: response.headers.get("location"),
            body: await response.text(),
          };
        };
        for (const path of routes) {
          const plain = await ask(path);
          expect([path, plain.status]).toEqual([
            path,
            path === picture ? 302 : 200,
          ]);
          expect(await ask(path, "session=forged")).toEqual(plain);
          expect(await ask(path, "session=fixture")).toEqual(plain);
        }
        expect(JSON.parse((await ask(deck)).body)).toMatchObject({
          title: "Boundary deck",
          cards: [{ image_url: picture }],
        });
        expect((await ask(picture)).location).toBe(
          "https://tcgplayer-cdn.tcgplayer.com/product/652798_200w.jpg"
        );
        expect(
          JSON.parse((await ask(`${deck}/versions/1/cost`)).body)
        ).toMatchObject({ amount: "0.21", priced_copies: "3" });

        // Each game answers for its own links only.
        const pokemonDeck = `/api/public/decks/${pokemonToken}`;
        expect((await ask(pokemonDeck)).status).toBe(200);
        expect((await ask(`/api/public/decks/${riftboundToken}`)).status).toBe(
          404
        );
        expect(
          (await ask(`/api/riftbound/public/decks/${pokemonToken}`)).status
        ).toBe(404);

        // Off, from the next request.
        replace(folder, "cards.json", { ...cards, enabled: false });
        for (const path of routes) expect((await ask(path)).status).toBe(404);
        expect((await ask(pokemonDeck)).status).toBe(200);
        replace(folder, "cards.json", cards);
        expect((await ask(deck)).status).toBe(200);

        // A folder with the other game's file is an outage, not a Deck.
        replace(folder, "current.json", pokemonDecks);
        replace(pokemonFolder, "current.json", riftboundDecks);
        for (const path of [
          `/api/riftbound/public/decks/${pokemonToken}`,
          `/api/public/decks/${riftboundToken}`,
        ])
          expect([path, (await ask(path)).status]).toEqual([path, 503]);

        expect(wakeups).toBe(started);
        const written = () => readFileSync(logs, "utf8");
        expect(
          await waitUntil(() =>
            written().includes("/api/riftbound/public/decks/{token}")
          )
        ).toBe(true);
        expect(written()).not.toContain("session-lookup");
        for (const secret of [riftboundToken, pokemonToken])
          expect(written()).not.toContain(secret);
      } finally {
        for (const child of children) child.kill();
        counter.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );
});
