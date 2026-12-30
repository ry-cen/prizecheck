import {
  freePort,
  hex,
  scriptedApi,
  signer,
  type Behaviour,
  type Seen,
} from "./support/gateway";
import { afterEach, describe, expect, it } from "vitest";
import { type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { Agent, request as httpRequest, type Server } from "node:http";
import { launch, serverReady } from "./support/servers";
import { identitySignature, riftboundRoute } from "../src/upstreams";

// ADR 0023 (2026-11-16 amendment and amendment 3): Riftbound gets its own /api/riftbound prefix through the gateway. It
// is off unless RIFTBOUND_API_ORIGIN names an upstream, and when on the gateway signs the collector's user id with
// Riftbound's own key. The session lookup is replaced by a stub that logs each call (support/riftbound-gateway.mjs);
// everything else is the real gateway.
const origin = "http://localhost:5173";
const cookie = "session=fixture";
const secret = "riftbound-gateway-test-internal-secret";
const betterAuthSecret = "riftbound-gateway-test-better-auth-secret";
const sign = signer(secret);
const riftboundKey = "riftbound-gateway-test-riftbound-key-0001";
const signRiftbound = signer(riftboundKey);

let gateway: ChildProcess | undefined;
let stderr = "";
let keyReads = 0;
const servers: Server[] = [];
const pokemonSeen: Seen[] = [];
const riftboundSeen: Seen[] = [];
let pokemonBehaviour: Behaviour = (_, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ from: "pokemon" }));
};
let riftboundBehaviour: Behaviour = (_, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ from: "riftbound" }));
};

async function listen(seen: Seen[], behaviour: () => Behaviour) {
  const server = scriptedApi(seen, behaviour);
  const port = await freePort();
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve)
  );
  servers.push(server);
  return port;
}

/**
 * Starts both mock upstreams and a gateway; `riftbound` picks the RIFTBOUND_API_ORIGIN setting, and `overrides` replaces
 * gateway settings (undefined removes one).
 */
async function start(
  riftbound: "unset" | "empty" | "on" | ((riftboundPort: number) => string),
  overrides: NodeJS.ProcessEnv = {}
) {
  pokemonSeen.length = 0;
  riftboundSeen.length = 0;
  const pokemonPort = await listen(pokemonSeen, () => pokemonBehaviour);
  const riftboundPort = await listen(riftboundSeen, () => riftboundBehaviour);
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OWNER_EMAIL: "owner@example.test",
    INTERNAL_AUTH_SECRET: secret,
    BETTER_AUTH_SECRET: betterAuthSecret,
    DATABASE_URL: "postgresql://unused/unused",
    AUTH_PORT: String(port),
    API_ORIGIN: `http://127.0.0.1:${pokemonPort}`,
    PUBLIC_ORIGIN: origin,
    RIFTBOUND_INTERNAL_AUTH_SECRET: riftboundKey,
  };
  delete env.RIFTBOUND_API_ORIGIN;
  if (riftbound === "empty") env.RIFTBOUND_API_ORIGIN = "";
  if (riftbound === "on")
    env.RIFTBOUND_API_ORIGIN = `http://127.0.0.1:${riftboundPort}`;
  if (typeof riftbound === "function")
    env.RIFTBOUND_API_ORIGIN = riftbound(riftboundPort);
  for (const [name, value] of Object.entries(overrides))
    if (value === undefined) delete env[name];
    else env[name] = value;
  gateway = launch(
    process.execPath,
    [
      "--import",
      "tsx",
      "--import",
      "./auth/tests/support/riftbound-gateway.mjs",
      "auth/src/server.ts",
    ],
    env
  );
  stderr = "";
  keyReads = 0;
  gateway.stderr?.on("data", (chunk) => {
    stderr += chunk;
    keyReads += String(chunk).split("riftbound-key-read").length - 1;
  });
  const base = `http://127.0.0.1:${port}`;
  await serverReady([gateway], base + "/auth/session");
  // The readiness probe is a session read of its own; count only what the test causes.
  stderr = "";
  return base;
}

async function stopAll() {
  if (gateway && gateway.exitCode === null) {
    gateway.kill();
    await new Promise((resolve) => gateway!.once("exit", resolve));
  }
  gateway = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
afterEach(stopAll);

/** A request with the target exactly as given: fetch() would normalise dot segments and backslashes first. */
function rawRequest(
  base: string,
  target: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {}
) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: new URL(base).port,
        path: target,
        method: options.method || "GET",
        headers: { cookie, ...options.headers },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode!, body }));
      }
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

const lookups = () => stderr.split("session-lookup").length - 1;

describe("Riftbound prefix, default off", () => {
  for (const setting of ["unset", "empty"] as const) {
    it(`answers 404 with no upstream contact or session lookup (${setting})`, async () => {
      const base = await start(setting);
      for (const method of ["GET", "POST"]) {
        const response = await fetch(base + "/api/riftbound/catalog/sets", {
          method,
          headers: { cookie, origin },
          body: method === "POST" ? "{}" : undefined,
        });
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "Not found" });
      }
      expect(pokemonSeen).toEqual([]);
      expect(riftboundSeen).toEqual([]);
      expect(lookups()).toBe(0);
    });
  }

  it("also answers 404 for the bare prefix and a cross-origin POST, without a lookup", async () => {
    const base = await start("unset");
    expect((await fetch(base + "/api/riftbound")).status).toBe(404);
    const cross = await fetch(base + "/api/riftbound/catalog/sets", {
      method: "POST",
      headers: { cookie, origin: "https://elsewhere.example" },
      body: "{}",
    });
    expect(cross.status).toBe(404);
    expect(pokemonSeen).toEqual([]);
    expect(lookups()).toBe(0);
  });
});

describe("whether Riftbound is on, which the web server asks before it serves /riftbound", () => {
  it("answers 204 with Riftbound on, to a visitor who is not signed in, without a lookup or upstream call", async () => {
    const base = await start("on");
    const response = await fetch(base + "/auth/riftbound");
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(
      (await fetch(base + "/auth/riftbound", { method: "POST" })).status
    ).toBe(404);
    expect(lookups()).toBe(0);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
  });

  for (const setting of ["unset", "empty", () => "not a url"] as const) {
    it(`answers 404 like any unknown path with Riftbound off (${typeof setting === "string" ? setting : "unparsable"})`, async () => {
      const base = await start(setting);
      for (const path of ["/auth/riftbound", "/auth/no-such-route"]) {
        const response = await fetch(base + path, { headers: { cookie } });
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "Not found" });
      }
      expect(lookups()).toBe(0);
    });
  }
});

describe("Riftbound prefix, with a synthetic upstream", () => {
  it("maps /api/riftbound/<rest> to /api/<rest> with the query kept", async () => {
    const base = await start("on");
    const response = await fetch(
      base + "/api/riftbound/catalog/editions?q=a&page=2",
      { headers: { cookie } }
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ from: "riftbound" });
    expect(riftboundSeen.map((r) => [r.method, r.url])).toEqual([
      ["GET", "/api/catalog/editions?q=a&page=2"],
    ]);
    expect(pokemonSeen).toEqual([]);
  });

  it("answers 404 for the bare prefix without a lookup or upstream call", async () => {
    const base = await start("on");
    const response = await fetch(base + "/api/riftbound", {
      headers: { cookie },
    });
    expect(response.status).toBe(404);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
    expect(lookups()).toBe(0);
  });

  it("answers 401 with no upstream call when there is no session", async () => {
    const base = await start("on");
    const response = await fetch(base + "/api/riftbound/catalog/sets");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required" });
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
  });

  it("answers 403 to a cross-origin POST before a lookup or upstream call", async () => {
    const base = await start("on");
    const response = await fetch(base + "/api/riftbound/catalog/sets", {
      method: "POST",
      headers: { cookie, origin: "https://elsewhere.example" },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect(riftboundSeen).toEqual([]);
    expect(lookups()).toBe(0);
  });

  it("forwards a same-origin POST body and content type", async () => {
    const base = await start("on");
    const response = await fetch(base + "/api/riftbound/catalog/sets", {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(response.status).toBe(200);
    expect(riftboundSeen).toHaveLength(1);
    expect(riftboundSeen[0].url).toBe("/api/catalog/sets");
    expect(riftboundSeen[0].body).toBe('{"a":1}');
    expect(riftboundSeen[0].headers["content-type"]).toBe("application/json");
  });

  it("signs the session's user id with Riftbound's key over the rewritten path, and drops client x-internal headers", async () => {
    const base = await start("on");
    await fetch(base + "/api/riftbound/catalog/sets?q=a", {
      headers: {
        cookie,
        "x-internal-user": "spoofed",
        "x-internal-time": "1",
        "x-internal-signature": "forged",
        "x-internal-budget-ms": "3000",
        "x-internal-caller": "spoofed",
      },
    });
    expect(riftboundSeen).toHaveLength(1);
    const { headers } = riftboundSeen[0];
    const names = Object.keys(headers);
    expect(
      names.filter((name) => name.startsWith("x-internal")).sort()
    ).toEqual(["x-internal-signature", "x-internal-time", "x-internal-user"]);
    expect(names).not.toContain("cookie");
    expect(names).not.toContain("authorization");
    const stamp = headers["x-internal-time"] as string;
    expect(Math.abs(Number(stamp) - Date.now() / 1000)).toBeLessThan(30);
    expect(headers["x-internal-user"]).toBe("stream-reader");
    expect(headers["x-internal-signature"]).toBe(
      signRiftbound(
        `GET\n/api/catalog/sets\n${hex("")}\nstream-reader\n${stamp}`
      )
    );
  });

  it("signs a POST body's hash with Riftbound's key", async () => {
    const base = await start("on");
    await fetch(base + "/api/riftbound/collection-imports/x/changes", {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(riftboundSeen).toHaveLength(1);
    const { headers } = riftboundSeen[0];
    const stamp = headers["x-internal-time"] as string;
    expect(headers["x-internal-signature"]).toBe(
      signRiftbound(
        `POST\n/api/collection-imports/x/changes\n${hex('{"a":1}')}\nstream-reader\n${stamp}`
      )
    );
  });

  it("relays the upstream status, content type and body", async () => {
    const base = await start("on");
    riftboundBehaviour = (_, response) => {
      response.writeHead(401, { "content-type": "application/json" });
      response.end('{"detail":"Authentication required"}');
    };
    try {
      const response = await fetch(base + "/api/riftbound/catalog/sets", {
        headers: { cookie },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.text()).toBe(
        '{"detail":"Authentication required"}'
      );
      riftboundBehaviour = (_, response) => {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("missing");
      };
      const missing = await fetch(base + "/api/riftbound/catalog/editions/x", {
        headers: { cookie },
      });
      expect(missing.status).toBe(404);
      expect(missing.headers.get("content-type")).toBe("text/plain");
      expect(await missing.text()).toBe("missing");
    } finally {
      riftboundBehaviour = (_, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ from: "riftbound" }));
      };
    }
  });
});

describe("Pokémon routes are unchanged", () => {
  for (const setting of ["unset", "on"] as const) {
    it(`still signs and forwards /api paths to the Pokémon upstream (Riftbound ${setting})`, async () => {
      const base = await start(setting);
      for (const path of [
        "/api/catalog/search?q=riftbound",
        "/api/riftboundx/thing",
        "/api/decks/riftbound",
      ]) {
        pokemonSeen.length = 0;
        const response = await fetch(base + path, { headers: { cookie } });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ from: "pokemon" });
        expect(pokemonSeen).toHaveLength(1);
        const seen = pokemonSeen[0];
        expect(seen.url).toBe(path);
        const stamp = seen.headers["x-internal-time"] as string;
        expect(seen.headers["x-internal-user"]).toBe("stream-reader");
        expect(seen.headers["x-internal-signature"]).toBe(
          sign(
            `GET\n${path.split("?")[0]}\n${hex("")}\nstream-reader\n${stamp}`
          )
        );
      }
      expect(riftboundSeen).toEqual([]);
    });
  }
});

describe("Riftbound prefix, request body limit", () => {
  const post = (base: string, body: string) =>
    fetch(base + "/api/riftbound/catalog/sets", {
      method: "POST",
      headers: { cookie, origin, "content-type": "text/plain" },
      body,
    });

  it("passes an ASCII body of exactly 16,384 bytes and refuses 16,385", async () => {
    const base = await start("on");
    expect((await post(base, "a".repeat(16_384))).status).toBe(200);
    expect(riftboundSeen).toHaveLength(1);
    expect(riftboundSeen[0].body).toHaveLength(16_384);
    riftboundSeen.length = 0;
    expect((await post(base, "a".repeat(16_385))).status).toBe(413);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
  });

  it("counts bytes: a multibyte body under 16,384 characters but over 16,384 bytes is refused", async () => {
    const base = await start("on");
    // 8,193 characters, 16,386 bytes.
    const response = await post(base, "é".repeat(8_193));
    expect(response.status).toBe(413);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
    // 8,192 characters is exactly 16,384 bytes and passes, bytes unchanged.
    expect((await post(base, "é".repeat(8_192))).status).toBe(200);
    expect(Buffer.byteLength(riftboundSeen[0].body)).toBe(16_384);
  });
});

describe("Riftbound prefix, raw request targets", () => {
  // Each target is sent exactly as written. The namespace is read twice, on the raw target and on the normalised path;
  // any disagreement, and any dot segment, encoded slash or backslash inside the namespace, is a 404 before a session
  // lookup, a body read or an upstream call.
  const refused = [
    "/api/riftbound/%2e%2e/loans",
    "/api/riftbound/%2E%2E/loans",
    "/api/riftbound/.%2e/loans",
    "/api/riftbound/../loans",
    "/api/riftbound/./catalog/sets",
    "/api/riftbound/%2e/catalog/sets",
    "/api/riftbound\\..\\loans",
    "/api/riftbound\\catalog\\sets",
    "/api/riftbound/x/%2e%2e/%2e%2e/loans",
    "/api/riftbound/catalog%2fsets",
    "/api/riftbound/catalog%2Fsets",
    "/api/riftbound/catalog%5csets",
    "/api/riftbound/catalog%5Csets",
    "/api/catalog/%2e%2e/riftbound/x",
    "/api/catalog/../riftbound/x",
    "/api/riftbound/%2e",
    "/api/riftbound/%2e?q=1",
  ];
  for (const setting of ["on", "unset"] as const) {
    it(`answers 404 with no lookup or upstream call (Riftbound ${setting})`, async () => {
      const base = await start(setting);
      for (const target of refused) {
        const response = await rawRequest(base, target);
        expect([target, response.status]).toEqual([target, 404]);
      }
      const cross = await rawRequest(base, "/api/riftbound/%2e%2e/loans", {
        method: "POST",
        headers: { origin: "https://elsewhere.example" },
        body: "{}",
      });
      expect(cross.status).toBe(404);
      expect(lookups()).toBe(0);
      expect(pokemonSeen).toEqual([]);
      expect(riftboundSeen).toEqual([]);
    });
  }

  it("answers 404 for the bare prefix with a trailing slash, without a lookup or upstream call", async () => {
    const base = await start("on");
    for (const target of ["/api/riftbound/", "/api/riftbound/?q=1"])
      expect([target, (await rawRequest(base, target)).status]).toEqual([
        target,
        404,
      ]);
    expect(lookups()).toBe(0);
    expect(pokemonSeen).toEqual([]);
    expect(riftboundSeen).toEqual([]);
  });

  it("forwards /api/riftbound//x as /api//x and sends /api//riftbound/x to the Pokémon upstream", async () => {
    const base = await start("on");
    expect((await rawRequest(base, "/api/riftbound//x")).status).toBe(200);
    expect(riftboundSeen.map((r) => r.url)).toEqual(["/api//x"]);
    expect(pokemonSeen).toEqual([]);
    riftboundSeen.length = 0;
    expect((await rawRequest(base, "/api//riftbound/x")).status).toBe(200);
    expect(pokemonSeen.map((r) => r.url)).toEqual(["/api//riftbound/x"]);
    expect(riftboundSeen).toEqual([]);
  });

  it("leaves other targets alone: a Pokémon path with dot segments still reaches the Pokémon upstream", async () => {
    const base = await start("on");
    expect((await rawRequest(base, "/api/catalog/../loans")).status).toBe(200);
    expect(pokemonSeen).toHaveLength(1);
    expect(riftboundSeen).toEqual([]);
  });
});

describe("Riftbound prefix, absolute-form targets", () => {
  // An absolute-form request line names its own path: `GET http://host/api/... HTTP/1.1`. The gateway reads that raw path
  // like an origin-form one, and refuses every absolute-form target that is in the namespace on either reading.
  const refused = [
    "http://host/api/riftbound/%2E%2e/loans",
    "HTTP://host/api/riftbound/x/%2e%2e/%2e%2e/loans",
    "http://host/api/riftbound/..\\loans",
    "http://host/api/catalog/%2e%2e/riftbound/x",
    "http://host/api/riftbound/x",
    "https://host:8443/api/riftbound/catalog/sets?q=a",
    "http://host/api/riftbound",
  ];
  for (const setting of ["on", "unset"] as const) {
    it(`answers 404 with no lookup or upstream call (Riftbound ${setting})`, async () => {
      const base = await start(setting);
      for (const target of refused) {
        const response = await rawRequest(base, target);
        expect([target, response.status]).toEqual([target, 404]);
      }
      const cross = await rawRequest(base, refused[0], {
        method: "POST",
        headers: { origin: "https://elsewhere.example" },
        body: "{}",
      });
      expect(cross.status).toBe(404);
      expect(lookups()).toBe(0);
      expect(pokemonSeen).toEqual([]);
      expect(riftboundSeen).toEqual([]);
    });
  }

  it("does not look at an absolute-form target outside the namespace", async () => {
    const base = await start("on");
    // What the gateway makes of this target is unchanged; it only must not be refused as a Riftbound target.
    await rawRequest(base, "http://host/api/catalog/x");
    expect(lookups()).toBe(1);
    expect(riftboundSeen).toEqual([]);
  });
});

describe("Riftbound prefix, origin setting", () => {
  it("ignores a trailing slash and any path in the setting", async () => {
    for (const suffix of ["/", "/prefix/", "/prefix"]) {
      const base = await start((port) => `http://127.0.0.1:${port}${suffix}`);
      expect(
        (
          await fetch(base + "/api/riftbound/catalog/sets?q=a", {
            headers: { cookie },
          })
        ).status
      ).toBe(200);
      expect(riftboundSeen.map((r) => r.url)).toEqual([
        "/api/catalog/sets?q=a",
      ]);
      await stopAll();
    }
  });

  it("treats an unparsable or non-HTTP value as off, with no crash", async () => {
    for (const value of [
      "not a url",
      "127.0.0.1:9",
      "ftp://example.test",
      "  ",
    ]) {
      const base = await start(() => value);
      const response = await fetch(base + "/api/riftbound/catalog/sets", {
        headers: { cookie },
      });
      expect([value, response.status]).toEqual([value, 404]);
      expect(lookups()).toBe(0);
      expect(riftboundSeen).toEqual([]);
      expect((await fetch(base + "/auth/session")).status).toBe(200);
      await stopAll();
    }
  });
});

describe("Riftbound and Pokémon prefixes together", () => {
  // /api/pokemon (Pokémon routes under their per-game prefix) and /api/riftbound are separate namespaces. Neither may be
  // used to reach the other's upstream, whichever way the target is spelled and whether or not Riftbound is on.
  const pokemonRefused = [
    "/api/pokemon/riftbound/catalog/editions",
    "/api/pokemon/%2e%2e/riftbound/catalog/editions",
    "/api/pokemon/../riftbound/catalog/editions",
    "/api/pokemon/catalog/%2e%2e/%2e%2e/riftbound/x",
    "/api/pokemon\\..\\riftbound\\x",
    "/api\\pokemon\\catalog\\editions",
    "/api/pokemon/catalog%2f..%2friftbound",
  ];
  for (const setting of ["on", "unset"] as const) {
    it(`never serves a /api/pokemon target that names or climbs to Riftbound (Riftbound ${setting})`, async () => {
      const base = await start(setting);
      for (const target of pokemonRefused) {
        const response = await rawRequest(base, target);
        expect([target, response.status]).toEqual([target, 404]);
      }
      expect(lookups()).toBe(0);
      expect(pokemonSeen).toEqual([]);
      expect(riftboundSeen).toEqual([]);
    });
  }

  it("serves a moved Pokémon route to the Pokémon upstream only, and the old path the same way, with Riftbound on", async () => {
    const base = await start("on");
    for (const target of [
      "/api/pokemon/catalog/editions?q=1",
      "/api/catalog/editions?q=1",
    ]) {
      pokemonSeen.length = 0;
      const response = await rawRequest(base, target);
      expect([target, response.status]).toEqual([target, 200]);
      expect(pokemonSeen.map((r) => r.url)).toEqual([
        "/api/catalog/editions?q=1",
      ]);
    }
    expect(riftboundSeen).toEqual([]);
  });

  it("sends /api/riftbound/pokemon/<rest> to the Riftbound upstream as a Riftbound path, never to the Pokémon one", async () => {
    const base = await start("on");
    const response = await rawRequest(
      base,
      "/api/riftbound/pokemon/catalog/editions"
    );
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ from: "riftbound" });
    expect(riftboundSeen.map((r) => r.url)).toEqual([
      "/api/pokemon/catalog/editions",
    ]);
    expect(pokemonSeen).toEqual([]);
  });

  it("answers 404 for /api/riftbound/pokemon/<rest> with Riftbound off, and for every climbing spelling with it on", async () => {
    let base = await start("unset");
    expect(
      (await rawRequest(base, "/api/riftbound/pokemon/catalog/editions")).status
    ).toBe(404);
    expect(lookups()).toBe(0);
    expect(pokemonSeen).toEqual([]);
    await stopAll();
    base = await start("on");
    for (const target of [
      "/api/riftbound/%2e%2e/pokemon/catalog/editions",
      "/api/riftbound/../pokemon/catalog/editions",
      "/api/riftbound\\pokemon\\catalog\\editions",
      "/api/riftbound/pokemon%2fcatalog",
      "/api/pokemon/%2e%2e/riftbound/catalog/sets",
    ]) {
      const response = await rawRequest(base, target);
      expect([target, response.status]).toEqual([target, 404]);
    }
    expect(lookups()).toBe(0);
    expect(pokemonSeen).toEqual([]);
    expect(riftboundSeen).toEqual([]);
  });

  it("applies each upstream's own body cap: 16 KiB through /api/riftbound and through a budgeted /api/pokemon route", async () => {
    const base = await start("on");
    const post = (target: string, body: string) =>
      rawRequest(base, target, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body,
      });
    expect((await post("/api/riftbound/x", "a".repeat(16_385))).status).toBe(
      413
    );
    expect(riftboundSeen).toEqual([]);
    expect(
      (await post("/api/pokemon/trades/value", "a".repeat(16_385))).status
    ).toBe(413);
    expect(pokemonSeen).toEqual([]);
  });
});

describe("Riftbound prefix, the signed path", () => {
  // The Riftbound backend checks the signature over request.url.path, which Starlette reads percent-decoded. The gateway
  // signs that decoded path and forwards the target as it reads it, so the two agree.
  it("signs a percent-encoded path decoded, as the backend reads it, and forwards it encoded", async () => {
    const base = await start("on");
    const response = await rawRequest(
      base,
      "/api/riftbound/catalog/editions/caf%C3%A9%20one?q=a%20b"
    );
    expect(response.status).toBe(200);
    expect(riftboundSeen.map((r) => r.url)).toEqual([
      "/api/catalog/editions/caf%C3%A9%20one?q=a%20b",
    ]);
    const { headers } = riftboundSeen[0];
    const stamp = headers["x-internal-time"] as string;
    expect(headers["x-internal-signature"]).toBe(
      signRiftbound(
        `GET\n/api/catalog/editions/café one\n${hex("")}\nstream-reader\n${stamp}`
      )
    );
  });

  it("answers 404, without a lookup or upstream call, to a path the backend would read differently or not at all", async () => {
    const base = await start("on");
    for (const target of [
      "/api/riftbound/catalog/a%3Fb",
      "/api/riftbound/catalog/a%23b",
      "/api/riftbound/catalog/a%0Ab",
      "/api/riftbound/catalog/a%09b",
      "/api/riftbound/catalog/a%7Fb",
      "/api/riftbound/catalog/a%FFb",
      "/api/riftbound/catalog/a%zzb",
      "/api/riftbound/catalog/a%C3",
    ]) {
      const response = await rawRequest(base, target);
      expect([target, response.status]).toEqual([target, 404]);
    }
    expect(lookups()).toBe(0);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
  });
});

describe("Riftbound prefix, no Pokémon route features", () => {
  // Pokémon's route tables match upstream paths literally. A Riftbound path rewritten to the same /api/<rest> gets none of
  // their features: no budget, no health exemption, no art handling, and only Riftbound's own import limits and download
  // routes (the next describe). Its public paths are anonymous too, by a rule of their own (below).
  it("sends no budget on a path Pokémon budgets", async () => {
    const base = await start("on");
    await fetch(base + "/api/riftbound/trades/value", {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: "{}",
    });
    await fetch(base + "/api/riftbound/decks/x/cost", { headers: { cookie } });
    expect(riftboundSeen.map((r) => r.url)).toEqual([
      "/api/trades/value",
      "/api/decks/x/cost",
    ]);
    for (const seen of riftboundSeen)
      expect(
        Object.keys(seen.headers)
          .filter((name) => name.startsWith("x-internal"))
          .sort()
      ).toEqual(["x-internal-signature", "x-internal-time", "x-internal-user"]);
  });

  it("keeps 16 KiB on Pokémon's decklist import paths", async () => {
    const base = await start("on");
    for (const path of [
      "/api/riftbound/decks/import",
      "/api/riftbound/decks/import/review",
    ]) {
      const response = await fetch(base + path, {
        method: "POST",
        headers: { cookie, origin, "content-type": "text/plain" },
        body: "a".repeat(16_385),
      });
      expect([path, response.status]).toEqual([path, 413]);
    }
    expect(riftboundSeen).toEqual([]);
  });

  it("needs a session on the health path, which Pokémon serves anonymously", async () => {
    const base = await start("on");
    expect((await fetch(base + "/api/riftbound/health")).status).toBe(401);
    expect(riftboundSeen).toEqual([]);
    const response = await fetch(base + "/api/riftbound/health", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    expect(riftboundSeen[0].headers["x-internal-user"]).toBe("stream-reader");
  });

  it("passes a linked picture's redirect to the browser unfollowed, and only to the linked address shape", async () => {
    const base = await start("on");
    const picture =
      "https://tcgplayer-cdn.tcgplayer.com/product/652798_200w.jpg";
    let location = picture;
    riftboundBehaviour = (_, response) => {
      response.writeHead(302, {
        location,
        "cache-control": "private, max-age=86400",
        "set-cookie": "leak=1",
      });
      response.end();
    };
    const ask = (path: string, headers: Record<string, string> = { cookie }) =>
      fetch(base + path, { headers, redirect: "manual" });
    try {
      const response = await ask("/api/riftbound/art/x/small");
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(picture);
      expect(response.headers.get("cache-control")).toBe(
        "private, max-age=86400"
      );
      expect(response.headers.get("set-cookie")).toBeNull();
      // Asked of Riftbound, signed over the path its backend reads, and never of Pokémon's art route.
      expect(riftboundSeen.map((r) => r.url)).toEqual(["/api/art/x/small"]);
      const stamp = riftboundSeen[0].headers["x-internal-time"] as string;
      expect(riftboundSeen[0].headers["x-internal-signature"]).toBe(
        signRiftbound(
          `GET\n/api/art/x/small\n${hex("")}\nstream-reader\n${stamp}`
        )
      );
      expect(pokemonSeen).toEqual([]);

      expect((await ask("/api/riftbound/art/x/small", {})).status).toBe(401);
      expect(riftboundSeen).toHaveLength(1);

      for (location of [
        "https://example.test/product/652798_200w.jpg",
        "https://tcgplayer-cdn.tcgplayer.com.example.test/product/1_200w.jpg",
        "https://tcgplayer-cdn.tcgplayer.com/product/652798_200w.jpg?next=1",
        "https://tcgplayer-cdn.tcgplayer.com/other/652798_200w.jpg",
        "/api/art/y/small",
      ]) {
        const refused = await ask("/api/riftbound/art/x/small");
        expect(refused.headers.get("location")).toBeNull();
      }
      // Any other Riftbound route still refuses a redirect, the linked shape included.
      location = picture;
      const elsewhere = await ask("/api/riftbound/catalog/sets");
      expect(elsewhere.status).toBe(503);
      expect(elsewhere.headers.get("location")).toBeNull();
      expect(pokemonSeen).toEqual([]);
    } finally {
      riftboundBehaviour = (_, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ from: "riftbound" }));
      };
    }
  });

  it("refuses art bytes and a CSV outside Riftbound's download routes, and relays a busy answer without Pokémon's retry hint", async () => {
    const base = await start("on");
    riftboundBehaviour = (request, response) => {
      if (request.url === "/api/art/x/200") {
        response.writeHead(200, {
          "content-type": "image/png",
          "cache-control": "public, max-age=60",
        });
        response.end("png");
      } else if (request.url === "/api/art/y/200") {
        response.writeHead(503, {
          "content-type": "application/json",
          "retry-after": "5",
        });
        response.end("{}");
      } else {
        response.writeHead(200, {
          "content-type": "text/csv",
          "content-disposition": 'attachment; filename="left-out.csv"',
        });
        response.end("a,b\n");
      }
    };
    try {
      const art = await fetch(base + "/api/riftbound/art/x/200", {
        headers: { cookie },
      });
      expect(art.status).toBe(503);
      expect(art.headers.get("cache-control")).toBe("no-store");
      expect(art.headers.get("cross-origin-resource-policy")).toBeNull();
      const busy = await fetch(base + "/api/riftbound/art/y/200", {
        headers: { cookie },
      });
      expect(busy.status).toBe(503);
      expect(await busy.text()).toBe("{}");
      expect(busy.headers.get("retry-after")).toBeNull();
      const download = await fetch(base + "/api/riftbound/decks/x/export", {
        headers: { cookie },
      });
      expect(download.status).toBe(503);
      expect(download.headers.get("content-disposition")).toBeNull();
      expect(await download.text()).not.toContain("a,b");
    } finally {
      riftboundBehaviour = (_, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ from: "riftbound" }));
      };
    }
  });
});

describe("Riftbound prefix, sort and Collection Import limits, and downloads", () => {
  // Riftbound's own table entries (#787), matched on the path its backend reads: the start route takes a file up to
  // 5 MiB and the changes route 64 KiB, as Pokémon's do, and the skipped and left-out rows and the TCGplayer text lists
  // stream as attachments.
  const FIVE_MIB = 5 * 1024 * 1024;
  /** `size` bytes holding every byte value in turn: NUL, invalid UTF-8 and all. */
  const binary = (size: number) => {
    const bytes = Buffer.alloc(size);
    for (let index = 0; index < size; index += 1) bytes[index] = index % 256;
    return bytes;
  };
  const post = (
    base: string,
    path: string,
    body: string | Buffer,
    contentType = "application/json",
    method = "POST"
  ) =>
    fetch(base + path, {
      method,
      headers: { cookie, origin, "content-type": contentType },
      body,
    });

  it("lets the start route carry a 5 MiB file, forwarded as the bytes that arrived, and refuses 5 MiB + 1 byte with 413", async () => {
    const base = await start("on");
    const file = binary(FIVE_MIB);
    const started = await post(
      base,
      "/api/riftbound/collection-imports?location_id=leaf-1",
      file,
      "application/zip"
    );
    expect(started.status).toBe(200);
    expect(riftboundSeen).toHaveLength(1);
    const [seen] = riftboundSeen;
    expect(seen.url).toBe("/api/collection-imports?location_id=leaf-1");
    expect(seen.headers["content-type"]).toBe("application/zip");
    expect(seen.bytes.equals(file)).toBe(true);
    // Signed with Riftbound's key over the path its backend reads, without the query, and over the bytes forwarded.
    const stamp = seen.headers["x-internal-time"] as string;
    expect(seen.headers["x-internal-signature"]).toBe(
      signRiftbound(
        `POST\n/api/collection-imports\n${hex(file)}\nstream-reader\n${stamp}`
      )
    );
    const refused = await post(
      base,
      "/api/riftbound/collection-imports?location_id=leaf-1",
      Buffer.concat([file, Buffer.from([0x0a])]),
      "text/csv"
    );
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({ error: "Payload too large" });
    expect(riftboundSeen).toHaveLength(1);
    expect(pokemonSeen).toEqual([]);
  });

  it("gives the changes route 64 KiB and keeps every other Riftbound route at 16 KiB", async () => {
    const base = await start("on");
    const wide = " ".repeat(65_536 - 2) + "{}";
    const changes = "/api/riftbound/collection-imports/x/changes";
    expect((await post(base, changes, wide)).status).toBe(200);
    expect(riftboundSeen.map((r) => [r.url, r.body])).toEqual([
      ["/api/collection-imports/x/changes", wide],
    ]);
    expect((await post(base, changes, wide + " ")).status).toBe(413);
    expect(riftboundSeen).toHaveLength(1);
    const narrow = " ".repeat(16_384 - 2) + "{}";
    for (const path of [
      "/api/riftbound/collection-imports/x/save",
      "/api/riftbound/collection-imports/x/changes/more",
      "/api/riftbound/collection-imports/x",
      "/api/riftbound/collection-imports/",
      "/api/riftbound/collection-imports/current",
      "/api/riftbound/locations",
      "/api/riftbound/decks/import",
    ]) {
      riftboundSeen.length = 0;
      expect([path, (await post(base, path, narrow)).status]).toEqual([
        path,
        200,
      ]);
      expect([path, (await post(base, path, narrow + " ")).status]).toEqual([
        path,
        413,
      ]);
      expect(riftboundSeen).toHaveLength(1);
    }
    // Only POST gets the start route's 5 MiB.
    riftboundSeen.length = 0;
    const put = await post(
      base,
      "/api/riftbound/collection-imports?location_id=leaf-1",
      narrow + " ",
      "text/csv",
      "PUT"
    );
    expect(put.status).toBe(413);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
  });

  it("gives a sort 64 KiB, so its largest 300-item body reaches Riftbound, and keeps the other Moves routes at 16 KiB", async () => {
    const base = await start("on");
    const id = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
    const largest = "9223372036854775807";
    const item = `{"edition_id": "${id}", "expected_version": ${largest}, "quantity": "${largest}", "destination_id": "${id}"}`;
    const body = `{"source_id": "${id}", "items": [${Array(300).fill(item).join(", ")}], "idempotency_key": "${id}"}`;
    const sort = "/api/riftbound/moves/sort";
    expect((await post(base, sort, body)).status).toBe(200);
    expect(riftboundSeen.map((r) => [r.url, r.body])).toEqual([
      ["/api/moves/sort", body],
    ]);
    const past = " ".repeat(65_536 - 1) + "{}";
    expect((await post(base, sort, past)).status).toBe(413);
    for (const path of [
      "/api/riftbound/moves/sort/",
      "/api/riftbound/moves/manifests/x/items",
    ])
      expect([path, (await post(base, path, body)).status]).toEqual([
        path,
        413,
      ]);
    expect(riftboundSeen).toHaveLength(1);
    expect(pokemonSeen).toEqual([]);
  });

  it("streams the skipped and left-out rows byte-identical, with their content type and disposition", async () => {
    const base = await start("on");
    // A BOM, which a text relay would drop, then bytes that aren't UTF-8 (Windows-1252 "Poké"), which it would replace.
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("Name,Set\r\nPok\xe9,Origins\r\n", "latin1"),
    ]);
    riftboundBehaviour = (request, response) => {
      response.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${request.url!.split("/").at(-1)}"`,
        "cache-control": "no-store",
      });
      response.end(bytes);
    };
    try {
      for (const name of ["skipped.csv", "left-out.csv"]) {
        const response = await fetch(
          base + `/api/riftbound/collection-imports/x/${name}`,
          { headers: { cookie } }
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(
          "text/csv; charset=utf-8"
        );
        expect(response.headers.get("content-disposition")).toBe(
          `attachment; filename="${name}"`
        );
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(
          true
        );
      }
      expect(riftboundSeen.map((r) => r.url)).toEqual([
        "/api/collection-imports/x/skipped.csv",
        "/api/collection-imports/x/left-out.csv",
      ]);
    } finally {
      riftboundBehaviour = (_, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ from: "riftbound" }));
      };
    }
  });

  it("streams both TCGplayer text lists as files, and no path beside them", async () => {
    const base = await start("on");
    const text = "3 Synthetic Dragon [OGN] 001/298\n1 Kai\u2019Sa";
    const disposition = 'attachment; filename="tcgplayer-mass-entry.txt"';
    riftboundBehaviour = (_, response) => {
      response.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": disposition,
      });
      response.end(text);
    };
    const read = (path: string) =>
      fetch(base + "/api/riftbound" + path, { headers: { cookie } });
    try {
      for (const path of [
        "/decks/x/exports/tcgplayer.txt?owner_revision=3&scope=deck_list&list=foil",
        "/want-list/exports/tcgplayer.txt?owner_revision=3&settings_revision=1&deck_lists=d&list=main",
      ]) {
        riftboundSeen.length = 0;
        const response = await read(path);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(
          "text/plain; charset=utf-8"
        );
        expect(response.headers.get("content-disposition")).toBe(disposition);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).toBe(text);
        expect(riftboundSeen.map((r) => r.url)).toEqual(["/api" + path]);
      }
      for (const path of [
        "/decks/x/exports/tcgplayer",
        "/decks/x/exports/tcgplayer.txt/more",
        "/decks/x/y/exports/tcgplayer.txt",
        "/decks/exports/tcgplayer.txt",
        "/want-list/exports/tcgplayer",
        "/want-list/x/exports/tcgplayer.txt",
        "/want-list/exports/tcgplayer-txt",
      ]) {
        const response = await read(path);
        expect([path, response.headers.get("content-disposition")]).toEqual([
          path,
          null,
        ]);
        await response.text();
      }
      expect(pokemonSeen).toEqual([]);
    } finally {
      riftboundBehaviour = (_, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ from: "riftbound" }));
      };
    }
  });

  it("never follows a backend redirect, so the signed request is never sent again", async () => {
    const base = await start("on");
    // Starlette answers a trailing-slash spelling with a 307 to the other spelling, on the same backend.
    riftboundBehaviour = (request, response) => {
      response.writeHead(307, { location: request.url!.replace(/\/$/, "") });
      response.end();
    };
    try {
      const started = await post(
        base,
        "/api/riftbound/collection-imports/",
        "Name\n",
        "text/csv"
      );
      expect(started.status).toBe(503);
      const download = await fetch(
        base + "/api/riftbound/collection-imports/x/skipped.csv/",
        { headers: { cookie } }
      );
      expect(download.status).toBe(503);
      expect(download.headers.get("location")).toBeNull();
      expect(riftboundSeen.map((r) => [r.method, r.url])).toEqual([
        ["POST", "/api/collection-imports/"],
        ["GET", "/api/collection-imports/x/skipped.csv/"],
      ]);
      expect(pokemonSeen).toEqual([]);
    } finally {
      riftboundBehaviour = (_, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ from: "riftbound" }));
      };
    }
  });

  it("leaves Pokémon's start route, and its /api/pokemon twin, at Pokémon's 5 MiB with Riftbound on", async () => {
    const base = await start("on");
    const file = binary(FIVE_MIB);
    for (const path of [
      "/api/collection-imports?location_id=leaf-1",
      "/api/pokemon/collection-imports?location_id=leaf-1",
    ]) {
      pokemonSeen.length = 0;
      expect([path, (await post(base, path, file, "text/csv")).status]).toEqual(
        [path, 200]
      );
      expect(pokemonSeen.map((r) => r.url)).toEqual([
        "/api/collection-imports?location_id=leaf-1",
      ]);
      expect(pokemonSeen[0].bytes.equals(file)).toBe(true);
      const stamp = pokemonSeen[0].headers["x-internal-time"] as string;
      expect(pokemonSeen[0].headers["x-internal-signature"]).toBe(
        sign(
          `POST\n/api/collection-imports\n${hex(file)}\nstream-reader\n${stamp}`
        )
      );
    }
    expect(riftboundSeen).toEqual([]);
  });
});

describe("Riftbound prefix, the types of answer it sends on", () => {
  // A page or script from Riftbound's service would run on the site's own address, as the visitor, so only JSON, plain
  // text, the listed downloads and a linked picture's redirect get through.
  const REFUSED: (string | string[] | null)[] = [
    "text/html",
    "text/html; charset=utf-8",
    "application/xhtml+xml",
    "text/xml",
    "application/xml",
    "image/svg+xml",
    "text/javascript",
    "application/javascript",
    "text/css",
    "text/csv; charset=utf-8",
    "application/pdf",
    "application/octet-stream",
    "multipart/x-mixed-replace; boundary=x",
    "application/x-unknown",
    "nonsense",
    // Two types in one answer, which a browser may read as the last one.
    "application/json, text/html",
    ["application/json", "text/html"],
    "application/json; charset=utf-7",
    "application/jsonp",
    "text/plain; charset=utf-8; text/html",
    null,
  ];
  const page = "<!doctype html><script>synthetic()</script>";
  const PATHS = [
    "/catalog/sets",
    "/art/x/small",
    "/collection-imports/x/skipped.csv",
    "/want-list/exports/tcgplayer.txt",
  ];
  const read = (base: string, path: string) =>
    fetch(base + "/api/riftbound" + path, { headers: { cookie } });
  afterEach(() => {
    riftboundBehaviour = (_, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ from: "riftbound" }));
    };
    pokemonBehaviour = (_, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ from: "pokemon" }));
    };
  });

  for (const status of [200, 404, 500])
    it(`answers 503 in place of any other type sent with ${status}, on every kind of route`, async () => {
      const base = await start("on");
      for (const type of REFUSED)
        for (const path of PATHS) {
          riftboundBehaviour = (_, response) => {
            response.writeHead(status, type ? { "content-type": type } : {});
            response.end(page);
          };
          const response = await read(base, path);
          expect([
            type,
            path,
            response.status,
            response.headers.get("content-type"),
            response.headers.get("x-content-type-options"),
            await response.text(),
          ]).toEqual([
            type,
            path,
            503,
            "application/json",
            "nosniff",
            '{"error":"Service temporarily unavailable"}',
          ]);
        }
    });

  it("answers 503 to an attachment of an unlisted type, even on a download route", async () => {
    const base = await start("on");
    for (const type of [
      "text/html",
      "image/svg+xml",
      "text/csv, text/html",
      null,
    ])
      for (const path of PATHS.slice(2)) {
        riftboundBehaviour = (_, response) => {
          response.writeHead(200, {
            ...(type ? { "content-type": type } : {}),
            "content-disposition": 'attachment; filename="x.html"',
          });
          response.end(page);
        };
        const response = await read(base, path);
        expect([type, path, response.status]).toEqual([type, path, 503]);
        expect(response.headers.get("content-disposition")).toBeNull();
        expect(await response.text()).not.toContain("script");
      }
  });

  it("sends JSON and plain text on unchanged with nosniff, whatever the status", async () => {
    const base = await start("on");
    for (const type of [
      "application/json",
      "application/json; charset=utf-8",
      "text/plain",
      "text/plain; charset=utf-8",
    ])
      for (const status of [200, 201, 404, 409, 422, 500, 503]) {
        riftboundBehaviour = (_, response) => {
          response.writeHead(status, { "content-type": type });
          response.end('{"name":"Kai\u2019Sa"}');
        };
        const response = await read(base, "/catalog/sets");
        expect([
          response.status,
          response.headers.get("content-type"),
          response.headers.get("x-content-type-options"),
          await response.text(),
        ]).toEqual([status, type, "nosniff", '{"name":"Kai\u2019Sa"}']);
      }
  });

  it("refuses another type without waiting for a body that never ends", async () => {
    const base = await start("on");
    riftboundBehaviour = (_, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.write(page);
    };
    const response = await read(base, "/catalog/sets");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("script");
  });

  it("sends an empty answer without a type on", async () => {
    const base = await start("on");
    riftboundBehaviour = (_, response) => {
      response.writeHead(204);
      response.end();
    };
    const response = await read(base, "/catalog/sets");
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });

  it("sets nosniff on downloads, linked pictures and the gateway's own refusals", async () => {
    const base = await start("on");
    riftboundBehaviour = (request, response) => {
      if (request.url!.startsWith("/api/art/"))
        response.writeHead(302, {
          location:
            "https://tcgplayer-cdn.tcgplayer.com/product/652798_200w.jpg",
        });
      else
        response.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="skipped.csv"',
        });
      response.end();
    };
    for (const [path, status, headers] of [
      ["/collection-imports/x/skipped.csv", 200, { cookie }],
      ["/art/x/small", 302, { cookie }],
      ["/catalog/sets", 401, {}],
    ] as const) {
      const response = await fetch(base + "/api/riftbound" + path, {
        headers,
        redirect: "manual",
      });
      expect([
        path,
        response.status,
        response.headers.get("x-content-type-options"),
      ]).toEqual([path, status, "nosniff"]);
    }
  });

  it("leaves Pokémon's answers as they were, whatever their type", async () => {
    const base = await start("on");
    for (const type of ["application/xml", "text/html", null]) {
      pokemonBehaviour = (_, response) => {
        response.writeHead(200, type ? { "content-type": type } : {});
        response.end("<a/>");
      };
      const response = await fetch(base + "/api/public/sitemap.xml");
      expect([
        response.status,
        response.headers.get("content-type"),
        response.headers.get("x-content-type-options"),
        await response.text(),
      ]).toEqual([200, type ?? "application/json", null, "<a/>"]);
    }
  });
});

describe.each([
  ["Pokémon", "/api/public"],
  ["Riftbound", "/api/riftbound/public"],
])("%s's public reads, counted by visitor", (_, prefix) => {
  const token = "A".repeat(32);
  const deckPage = [
    `${prefix}/decks/${token}`,
    `${prefix}/decks/${token}/versions/1/cost`,
    `${prefix}/decks/${token}/versions/1/format-checks`,
  ];
  const discoverPage = [`${prefix}/decks`];
  const pictures = (page: string) =>
    Array.from(
      { length: 30 },
      (_, n) => `${prefix}/art/${page}${String(n).padStart(47, "0")}/small`
    );

  /** One read for each address and path, 50 at a time, as nginx passes them on. Answers in the order asked. */
  async function read(base: string, asked: { from: string; path: string }[]) {
    const agent = new Agent({ keepAlive: true, maxSockets: 50 });
    const answers: { status: number; retryAfter: number }[] = [];
    let next = 0;
    const one = ({ from, path }: { from: string; path: string }) =>
      new Promise<{ status: number; retryAfter: number }>((resolve, reject) => {
        const req = httpRequest(
          base + path,
          { agent, headers: { "x-real-ip": from } },
          (res) => {
            res.resume();
            res.on("end", () =>
              resolve({
                status: res.statusCode!,
                retryAfter: Number(res.headers["retry-after"] ?? 0),
              })
            );
          }
        );
        req.on("error", reject);
        req.end();
      });
    try {
      await Promise.all(
        Array.from({ length: 50 }, async () => {
          while (next < asked.length) {
            const index = next++;
            answers[index] = await one(asked[index]);
          }
        })
      );
    } finally {
      agent.destroy();
    }
    return answers;
  }
  const refusals = (answers: { status: number }[]) =>
    answers.filter(({ status }) => status !== 200);

  /** A gateway that takes the visitor's address from this test, with at least `seconds` left of the minute it counts. */
  async function startWithin(seconds: number) {
    const base = await start("on", { TRUSTED_PROXY_IPS: "127.0.0.1" });
    const left = 60_000 - (Date.now() % 60_000);
    if (left < seconds * 1_000)
      await new Promise((resolve) => setTimeout(resolve, left + 50));
    return base;
  }

  it("holds the limit for a visitor whose address changes within one network", async () => {
    const base = await startWithin(15);
    const [path] = deckPage;
    const network = Array.from({ length: 120 }, (_, n) => ({
      from: `2001:db8:1:2::${(n + 1).toString(16)}`,
      path,
    }));
    expect(refusals(await read(base, network))).toEqual([]);
    const [refused, neighbour] = await read(base, [
      { from: "2001:db8:1:2:ffff::1", path },
      { from: "2001:db8:1:3::1", path },
    ]);
    expect(refused.status).toBe(429);
    expect(refused.retryAfter).toBeGreaterThan(0);
    expect(neighbour.status).toBe(200);

    // One IPv4 address however it is written, and the next one apart.
    const spellings = ["203.0.113.5", "::ffff:203.0.113.5", "::ffff:cb00:7105"];
    const written = Array.from({ length: 120 }, (_, n) => ({
      from: spellings[n % 3],
      path,
    }));
    expect(refusals(await read(base, written))).toEqual([]);
    const after = await read(
      base,
      [...spellings, "203.0.113.6", "::ffff:203.0.113.7"].map((from) => ({
        from,
        path,
      }))
    );
    expect(after.map(({ status }) => status)).toEqual([
      429, 429, 429, 200, 200,
    ]);
  }, 90_000);

  it("lets several people on one network open a Deck and Discover with their pictures", async () => {
    const base = await startWithin(15);
    const asked = Array.from({ length: 5 }, (_, person) =>
      [...deckPage, ...pictures("d"), ...discoverPage, ...pictures("e")].map(
        (path) => ({ from: `2001:db8:1:2::${person + 1}`, path })
      )
    ).flat();
    expect(refusals(await read(base, asked))).toEqual([]);
  }, 90_000);

  // slow (capacity): sends a read from each of 10,000 visitors, as many as the gateway counts at once.
  it(
    "lets a new visitor read while it counts 10,000 others, and still refuses one over the limit",
    { tags: ["slow"], timeout: 120_000 },
    async () => {
      const base = await startWithin(20);
      const [path] = deckPage;
      const over = { from: "198.51.100.1", path };
      const visitor = (n: number) => ({
        from: `10.0.${n >> 8}.${n & 255}`,
        path,
      });
      expect(refusals(await read(base, Array(120).fill(over)))).toEqual([]);
      const others = Array.from({ length: 10_000 }, (_, n) => visitor(n));
      expect(refusals(await read(base, others))).toEqual([]);
      const statuses = (await read(base, [visitor(10_000), over])).map(
        ({ status }) => status
      );
      expect(statuses).toEqual([200, 429]);
    }
  );
});

describe("Riftbound's public paths", () => {
  // #1086: a path its backend reads under /api/public/ is an anonymous GET. Every other path needs a session.
  const token = "A".repeat(32);
  const deck = `/api/riftbound/public/decks/${token}`;
  const picturePath = `/api/riftbound/public/art/${"b".repeat(48)}/small`;
  const linked = "https://tcgplayer-cdn.tcgplayer.com/product/652798_200w.jpg";
  const answering = async (behaviour: Behaviour, run: () => Promise<void>) => {
    const usual = riftboundBehaviour;
    riftboundBehaviour = behaviour;
    try {
      await run();
    } finally {
      riftboundBehaviour = usual;
    }
  };

  it("answers no cookie, a forged one and a valid one alike, with no lookup and no identity sent on", async () => {
    const base = await start("on");
    const answers = new Set<string>();
    await answering(
      (_, response) => {
        response.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "public, max-age=60",
          "x-robots-tag": "noindex, nofollow",
          "set-cookie": "leak=1",
          "x-prizecheck-route": "GET /api/public/decks/{token}",
        });
        response.end('{"title":"<b>Deck</b>"}');
      },
      async () => {
        for (const sent of [undefined, "session=forged", cookie]) {
          const response = await fetch(`${base}${deck}/versions/2/cost?x=1`, {
            headers: {
              ...(sent ? { cookie: sent } : {}),
              authorization: "Bearer anything",
              "x-internal-user": "spoofed",
              "x-internal-time": "1",
              "x-internal-signature": "forged",
              "x-internal-caller": "spoofed",
            },
          });
          expect(response.headers.get("cache-control")).toBe("no-store");
          expect(response.headers.get("x-robots-tag")).toBe(
            "noindex, nofollow"
          );
          expect(response.headers.get("x-content-type-options")).toBe(
            "nosniff"
          );
          expect(response.headers.get("set-cookie")).toBeNull();
          expect(response.headers.get("x-prizecheck-route")).toBeNull();
          answers.add(
            `${response.status} ${response.headers.get("content-type")} ${await response.text()}`
          );
        }
      }
    );
    expect([...answers]).toEqual([
      '200 application/json {"title":"<b>Deck</b>"}',
    ]);
    expect(lookups()).toBe(0);
    expect(pokemonSeen).toEqual([]);
    expect(riftboundSeen).toHaveLength(3);
    for (const { url, headers } of riftboundSeen) {
      expect(url).toBe(`/api/public/decks/${token}/versions/2/cost?x=1`);
      expect(
        Object.keys(headers).filter(
          (name) =>
            name.startsWith("x-internal") ||
            name === "cookie" ||
            name === "authorization"
        )
      ).toEqual([]);
    }
  });

  it("refuses every method but GET with 405, from any origin, before a lookup or upstream call", async () => {
    const base = await start("on");
    for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
      for (const from of [origin, "https://elsewhere.example", undefined])
        for (const path of [deck, picturePath]) {
          const response = await fetch(base + path, {
            method,
            headers: { cookie, ...(from ? { origin: from } : {}) },
          });
          expect([method, from, response.status]).toEqual([method, from, 405]);
          expect(response.headers.get("allow")).toBe("GET");
        }
    // Pokémon's public paths still refuse another origin first.
    const pokemon = await fetch(`${base}/api/public/decks/${token}`, {
      method: "POST",
      headers: { origin: "https://elsewhere.example" },
    });
    expect(pokemon.status).toBe(403);
    expect(lookups()).toBe(0);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
  });

  it("never lets a private path through as a public one, however it is spelled", async () => {
    const base = await start("on");
    // Refused before anything looks at them: the two readings differ, or a dot segment or slash is hidden.
    for (const target of [
      "/api/riftbound/public/../collection/holdings",
      "/api/riftbound/public/%2e%2e/collection/holdings",
      "/api/riftbound/public/%2E./collection/holdings",
      "/api/riftbound/public/./../collection/holdings",
      "/api/riftbound/public/..%2fcollection/holdings",
      "/api/riftbound/public%2f..%2fcollection/holdings",
      "/api/riftbound/public/..\\collection/holdings",
      "/api/riftbound/public%5c..%5ccollection/holdings",
      "/api/riftbound/public%2fdecks/x",
      "/api/riftbound/%2e/public/decks/x",
      "/api/riftbound/decks/../public/decks/x",
      "/api/public/../riftbound/collection/holdings",
      "/api/public/%2e%2e/riftbound/collection/holdings",
      "/api/riftbound/public/%00/../decks",
      "/api/riftbound/public/x%3f/../../decks",
      `http://localhost${deck}`,
    ]) {
      const { status } = await rawRequest(base, target, {
        headers: { cookie: "" },
      });
      expect([target, status]).toEqual([target, 404]);
    }
    expect(riftboundSeen).toEqual([]);
    expect(lookups()).toBe(0);
    // Not public paths, so no session is a 401.
    for (const target of [
      "/api/riftbound/public",
      "/api/riftbound/publications",
      "/api/riftbound/publicdecks/x",
      "/api/riftbound/Public/decks/x",
      "/api/riftbound//public/decks/x",
      "/api/riftbound/public;/decks/x",
      "/api/riftbound/%2570ublic/decks/x",
      "/api/riftbound/decks/x/public/y",
      "/api/riftbound/decks?next=/api/public/",
      `/api/riftbound/decks/${token}/publication`,
      "/api/riftbound/art/x/small",
      "/api/riftbound/api/public/decks/x",
    ]) {
      const { status } = await rawRequest(base, target, {
        headers: { cookie: "" },
      });
      expect([target, status]).toEqual([target, 401]);
    }
    expect(riftboundSeen).toEqual([]);
    // Public ones stay under /api/public/ on the path the backend reads: it is sent what was checked.
    for (const target of [
      "/api/riftbound/%70ublic/decks/x",
      "/api/riftbound/public/%252e%252e/collection/holdings",
      "/api/riftbound/public/..;/collection/holdings",
      "/api/riftbound/public//collection/holdings",
    ]) {
      riftboundSeen.length = 0;
      const { status } = await rawRequest(base, target, {
        headers: { cookie: "" },
      });
      expect([target, status]).toEqual([target, 200]);
      expect(decodeURIComponent(riftboundSeen[0].url)).toMatch(
        /^\/api\/public\//
      );
      expect(riftboundSeen[0].headers["x-internal-user"]).toBeUndefined();
    }
    expect(pokemonSeen).toEqual([]);
  });

  it("limits one caller to 120 reads and 600 pictures a minute, apart from each other and from Pokémon's", async () => {
    const base = await start("on");
    // A new minute starts a new count, so start well inside one.
    const into = Date.now() % 60_000;
    if (into > 45_000)
      await new Promise((resolve) => setTimeout(resolve, 60_050 - into));
    const reads = async (path: string, count: number) => {
      const statuses: number[] = [];
      while (statuses.length < count)
        statuses.push(
          ...(await Promise.all(
            Array.from(
              { length: Math.min(20, count - statuses.length) },
              async () => {
                const response = await fetch(base + path);
                await response.arrayBuffer();
                return response.status;
              }
            )
          ))
        );
      return [200, 429].map(
        (status) => statuses.filter((found) => found === status).length
      );
    };
    expect(await reads(deck, 121)).toEqual([120, 1]);
    const refused = await fetch(base + deck, { headers: { cookie } });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(riftboundSeen).toHaveLength(120);
    // Pictures have a count of their own, and Pokémon's visitor still has every read.
    expect(await reads(picturePath, 601)).toEqual([600, 1]);
    expect(await reads(`/api/public/decks/${token}`, 121)).toEqual([120, 1]);
    expect(await reads("/api/public/art/x/small", 1)).toEqual([1, 0]);
    // A signed-in read isn't counted.
    const signedIn = await fetch(base + "/api/riftbound/catalog/sets", {
      headers: { cookie },
    });
    expect(signedIn.status).toBe(200);
  }, 90_000);

  it("sends a picture's redirect on with no session, only to TCGplayer's picture address, and never its bytes", async () => {
    const base = await start("on");
    let location = linked;
    await answering(
      (request, response) => {
        if (request.url!.endsWith("/large")) {
          response.writeHead(200, { "content-type": "image/jpeg" });
          response.end("bytes");
          return;
        }
        response.writeHead(302, {
          location,
          "cache-control": "public, max-age=300",
          "set-cookie": "leak=1",
        });
        response.end();
      },
      async () => {
        const ask = (path: string) =>
          fetch(base + path, { redirect: "manual" });
        const response = await ask(picturePath);
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe(linked);
        expect(response.headers.get("cache-control")).toBe(
          "public, max-age=300"
        );
        expect(response.headers.get("set-cookie")).toBeNull();
        for (location of [
          "https://example.test/product/652798_200w.jpg",
          "http://tcgplayer-cdn.tcgplayer.com/product/652798_200w.jpg",
          "https://tcgplayer-cdn.tcgplayer.com.example.test/product/1_200w.jpg",
          "https://tcgplayer-cdn.tcgplayer.com@example.test/product/1_200w.jpg",
          "https://tcgplayer-cdn.tcgplayer.com/product/652798_200w.jpg?next=1",
          "https://tcgplayer-cdn.tcgplayer.com/product/652798_in_1000x1000.jpg",
          "//example.test/product/652798_200w.jpg",
          "/api/art/y/small",
        ])
          expect((await ask(picturePath)).headers.get("location")).toBeNull();
        location = linked;
        for (const elsewhere of [
          deck,
          "/api/riftbound/public/edition-art/x/small/more",
          `${picturePath}/more`,
        ]) {
          const refused = await ask(elsewhere);
          expect(refused.status).toBe(503);
          expect(refused.headers.get("location")).toBeNull();
        }
        expect((await ask(picturePath.replace("small", "large"))).status).toBe(
          503
        );
      }
    );
    expect(lookups()).toBe(0);
  });

  it("answers 404 with no upstream call while Riftbound is off", async () => {
    const base = await start("unset");
    for (const path of [deck, picturePath])
      expect((await fetch(base + path)).status).toBe(404);
    expect(riftboundSeen).toEqual([]);
    expect(pokemonSeen).toEqual([]);
    expect(lookups()).toBe(0);
  });
});

describe("Riftbound's key", () => {
  const bad: [string, string | undefined][] = [
    ["missing", undefined],
    ["empty", ""],
    ["31 characters long", "short-riftbound-key-".padEnd(31, "x")],
    ["equal to INTERNAL_AUTH_SECRET", secret],
    ["equal to BETTER_AUTH_SECRET", betterAuthSecret],
  ];
  for (const [name, key] of bad)
    it(`stops the gateway at start-up when Riftbound is on and the key is ${name}, without printing it`, async () => {
      await expect(
        start("on", { RIFTBOUND_INTERNAL_AUTH_SECRET: key })
      ).rejects.toThrow();
      // Every line it wrote, not only what had arrived when the readiness probe saw it exit.
      if (!gateway!.stderr!.closed)
        await new Promise((resolve) => gateway!.stderr!.once("close", resolve));
      expect(gateway!.exitCode).not.toBe(0);
      expect(stderr).toContain(
        "Error: RIFTBOUND_INTERNAL_AUTH_SECRET must be at least 32 characters"
      );
      if (key) expect(stderr).not.toContain(key);
      expect(riftboundSeen).toEqual([]);
    });

  it("starts with a key of exactly 32 characters and signs with it", async () => {
    const key = "riftbound-key-of-32-characters!!";
    expect(key).toHaveLength(32);
    const base = await start("on", { RIFTBOUND_INTERNAL_AUTH_SECRET: key });
    expect(
      (
        await fetch(base + "/api/riftbound/catalog/sets", {
          headers: { cookie },
        })
      ).status
    ).toBe(200);
    const { headers } = riftboundSeen[0];
    const stamp = headers["x-internal-time"] as string;
    expect(headers["x-internal-signature"]).toBe(
      signer(key)(`GET\n/api/catalog/sets\n${hex("")}\nstream-reader\n${stamp}`)
    );
  });

  it("is never read while Riftbound is off, even when it would stop the gateway, and is read when it is on", async () => {
    for (const setting of ["unset", "empty"] as const) {
      const base = await start(setting, {
        RIFTBOUND_INTERNAL_AUTH_SECRET: secret,
      });
      await fetch(base + "/api/riftbound/catalog/sets", {
        headers: { cookie },
      });
      await fetch(base + "/api/catalog/sets", { headers: { cookie } });
      expect([setting, keyReads]).toEqual([setting, 0]);
      await stopAll();
    }
    await start("on");
    expect(keyReads).toBeGreaterThan(0);
  });
});

describe("Riftbound identity vector", () => {
  // The same fixed request is checked by api/tests/test_riftbound_identity_vector.py against the Riftbound verifier, so
  // the gateway's signer and the backend's check agree on the message, the key and the percent-decoded path.
  const vector = JSON.parse(
    readFileSync("api/tests/riftbound_contract/identity-vector.json", "utf8")
  ) as Record<string, string>;

  it("maps the gateway target to the backend's target and signed path, and signs it to the vector's signature", () => {
    const target = new URL(vector.gateway_target, origin);
    const route = riftboundRoute(target.pathname, vector.gateway_target);
    expect(route).toEqual({
      path: vector.signed_path,
      target: vector.backend_target,
    });
    expect(
      identitySignature(
        vector.key,
        vector.method,
        route!.path,
        hex(vector.body),
        vector.user,
        vector.stamp
      )
    ).toBe(vector.signature);
  });
});
