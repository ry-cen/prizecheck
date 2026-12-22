import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  gatewayRoute,
  logRequest,
  type RequestNotes,
} from "../src/requestLog.js";

/** Serves one request with `answer` and returns the lines logged for it. */
async function serve(path: string, answer: (notes: RequestNotes) => void) {
  const lines: string[] = [];
  const server = createServer((request, response) => {
    const pathname = new URL(request.url!, "http://gateway").pathname;
    response.once("close", () => server.close());
    answer(
      logRequest(response, request.method, pathname, performance.now(), (l) =>
        lines.push(l)
      )
    );
    response.writeHead(200).end("ok");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const closed = new Promise((resolve) => server.once("close", resolve));
  const { port } = server.address() as AddressInfo;
  await (
    await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { connection: "close" },
    })
  ).text();
  await closed;
  return lines.map((line) => JSON.parse(line));
}

describe("the gateway's request log", () => {
  it("logs the API's route template with the split times, never the path", async () => {
    const [line] = await serve(
      "/api/public/decks/secret-token?q=private",
      (notes) => {
        notes.route = "GET /api/public/decks/{token}";
        notes.sessionMs = 1.26;
        notes.upstreamMs = 20;
      }
    );
    expect(line).toMatchObject({
      service: "gateway",
      route: "GET /api/public/decks/{token}",
      status: 200,
      session_ms: 1.3,
      upstream_ms: 20,
    });
    expect(line.id).toMatch(/^[0-9a-f]{16}$/);
    expect(line.ms).toBeGreaterThanOrEqual(0);
    expect(line).not.toHaveProperty("aborted");
    expect(JSON.stringify(line)).not.toMatch(/secret|private/);
  });

  it("uses only fixed names for a request the API did not answer", async () => {
    const [line] = await serve("/api/invites/secret-token", () => undefined);
    expect(line.route).toBe("GET (gateway)");
    expect(gatewayRoute("/auth/session")).toBe("/auth/session");
    expect(gatewayRoute("/auth/sign-in/secret")).toBe(
      "/auth/sign-in/{provider}"
    );
    expect(gatewayRoute("/auth/secret-token")).toBe("(gateway)");
    expect(gatewayRoute("/auth/native/secret-token")).toBe("/auth/native");
  });

  it("points to the API's line when the API was asked but never named its route", async () => {
    const [line] = await serve("/api/decks/secret-token", (notes) => {
      notes.forwarded = true;
    });
    expect(line.route).toBe("GET (api)");
    const [other] = await serve("/api/riftbound/decks/x", (notes) => {
      notes.forwarded = true;
    });
    expect(other.route).toBe("GET /api/riftbound (api)");
  });

  it("does not log a caller who left before the answer as a success", async () => {
    const lines: string[] = [];
    const logged = new Promise<void>((resolve) => {
      const server = createServer((request, response) => {
        logRequest(response, request.method, "/api/x", 0, (line) => {
          lines.push(line);
          server.close(() => resolve());
        });
        leaving.abort();
      });
      const leaving = new AbortController();
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        fetch(`http://127.0.0.1:${port}/`, { signal: leaving.signal }).catch(
          () => undefined
        );
      });
    });
    await logged;
    expect(JSON.parse(lines[0])).toMatchObject({ status: 499, aborted: true });
  });

  it("leaves out the containers' health check", async () => {
    expect(await serve("/api/health", () => undefined)).toEqual([]);
  });
});
