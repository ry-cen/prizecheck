import { once } from "node:events";
import { connect } from "node:net";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freePort } from "./support/gateway";
import { launch, serverReady } from "./support/servers";

// One request must never stop the gateway for everyone else. Each case sends its request to a real gateway process as raw
// bytes, because fetch would tidy the target first, then checks that the same process answers the next request.
const origin = "http://localhost:5173";
let gateway: ChildProcess;
let port = 0;
let printed = "";

async function start(extra: NodeJS.ProcessEnv = {}, imports: string[] = []) {
  port = await freePort();
  printed = "";
  gateway = launch(
    process.execPath,
    [
      "--import",
      "tsx",
      "--import",
      "./auth/tests/support/stream-gateway.mjs",
      ...imports.flatMap((module) => ["--import", module]),
      "auth/src/server.ts",
    ],
    {
      ...process.env,
      AUTH_PORT: String(port),
      API_ORIGIN: "http://127.0.0.1:9",
      OWNER_EMAIL: "owner@example.test",
      INTERNAL_AUTH_SECRET: "unreadable-test-internal-key-32-characters",
      BETTER_AUTH_SECRET: "unreadable-test-session-key-32-characters",
      DATABASE_URL: "postgresql://unused.invalid/unused",
      PUBLIC_ORIGIN: origin,
      NODE_ENV: "test",
      ...extra,
    }
  );
  gateway.stderr!.on("data", (chunk) => (printed += chunk));
  await serverReady([gateway], `http://127.0.0.1:${port}/auth/session`);
}

async function stop() {
  if (gateway.exitCode !== null || gateway.signalCode !== null) return;
  const exited = once(gateway, "exit");
  gateway.kill();
  await exited;
}

/** Everything the gateway sends back for one raw request, or "" when it drops the connection. */
function send(line: string, ...headers: string[]) {
  return new Promise<string>((resolve) => {
    let answer = "";
    const socket = connect(port, "127.0.0.1", () =>
      socket.write(
        [
          `${line} HTTP/1.1`,
          "host: localhost",
          "connection: close",
          ...headers,
          "",
          "",
        ].join("\r\n")
      )
    );
    socket.setEncoding("latin1");
    socket.on("data", (chunk) => (answer += chunk));
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(answer));
  });
}

const statusOf = (answer: string) => Number(answer.split(" ")[1]);

async function stillServing() {
  expect(statusOf(await send("GET /auth/session"))).toBe(200);
  expect(gateway.exitCode).toBeNull();
}

const UNREADABLE = [
  "//[/../api/x",
  "//[/../auth/session",
  "//[/../api/health",
  "//host:99999/../api/x",
  "http://[/api/x",
  "//%/../auth/methods",
];

describe("a request target the gateway can't read", () => {
  beforeEach(() => start(), 40_000);
  afterEach(stop);

  it.each(UNREADABLE)("answers %s with 400 and keeps serving", async (path) => {
    const answer = await send(`GET ${path}`);
    expect(statusOf(answer)).toBe(400);
    expect(answer).toContain('{"error":"Bad request"}');
    await stillServing();
    expect(printed).toBe("");
  });

  it("answers any method the same way", async () => {
    expect(
      statusOf(await send("POST //[/../auth/sign-out", "content-length: 0"))
    ).toBe(400);
    await stillServing();
  });
});

describe("a request target the gateway can't read, with native sign-in on", () => {
  beforeEach(() => start({ NATIVE_SIGN_IN: "on" }), 40_000);
  afterEach(stop);

  it("answers 400, or 401 with an Authorization header, and keeps serving", async () => {
    expect(statusOf(await send("GET //[/../api/x"))).toBe(400);
    await stillServing();
    expect(
      statusOf(await send("GET //[/../api/x", "authorization: Bearer x"))
    ).toBe(401);
    await stillServing();
  });
});

describe("a sign-in answer the gateway can't send on", () => {
  beforeEach(() => start(), 40_000);
  afterEach(stop);

  it("fails the sign-out alone", async () => {
    expect(
      statusOf(
        await send(
          "POST /auth/sign-out",
          `origin: ${origin}`,
          "content-length: 0"
        )
      )
    ).toBe(503);
    await stillServing();
  });

  it("sends a provider callback back to the sign-in page", async () => {
    const answer = await send("GET /api/auth/callback/fixture?state=x");
    expect(statusOf(answer)).toBe(302);
    expect(answer).toContain("/sign-in?error=internal_server_error");
    await stillServing();
  });
});

// Node's own writeHead fails for a request that carries this header, so the gateway's error answers fail with it.
const BROKEN_ANSWERS = `data:text/javascript,${encodeURIComponent(`
  import { ServerResponse } from "node:http";
  const { writeHead } = ServerResponse.prototype;
  ServerResponse.prototype.writeHead = function (...args) {
    if (this.req.headers["x-broken"]) throw new Error("broken");
    return writeHead.apply(this, args);
  };
`)}`;

describe("a fault nothing in the gateway handles", () => {
  beforeEach(() => start({}, [BROKEN_ANSWERS]), 40_000);
  afterEach(stop);

  it("drops that request, logs its kind and keeps serving", async () => {
    expect(await send("GET /auth/session", "x-broken: 1")).toBe("");
    await stillServing();
    expect(printed).toContain("Gateway request failed Error");
  });
});
