import { describe, expect, it } from "vitest";
import { logUpstream, pathOnly, redact } from "../testing/request-log/core.js";

const ORIGIN = "http://127.0.0.1:8000";
// 32 characters, an Invite Link's or Published Deck's shape.
const TOKEN = "Ab3-_xYz9Q".repeat(3) + "Ab";

describe("the test stack's gateway request log", () => {
  it("times an upstream fetch without its query or headers", async () => {
    const lines: string[] = [];
    const logged = logUpstream(
      async () => new Response("", { status: 200 }),
      ORIGIN,
      (text) => lines.push(text)
    );
    await logged(`${ORIGIN}/api/location-tree?token=secret`, {
      method: "GET",
      headers: { cookie: "session=secret" },
    });
    expect(lines[0]).toBe("f1 fetch start GET /api/location-tree");
    expect(lines[1]).toMatch(
      /^f1 fetch end GET \/api\/location-tree 200 \d+ms$/
    );
    expect(lines.join("\n")).not.toContain("secret");
  });

  it("names a failed fetch by its error and cause, and passes it on", async () => {
    const lines: string[] = [];
    const failure = new TypeError("fetch failed", {
      cause: Object.assign(new Error("x"), { code: "ECONNRESET" }),
    });
    const logged = logUpstream(
      async () => {
        throw failure;
      },
      ORIGIN,
      (text) => lines.push(text)
    );
    await expect(logged(`${ORIGIN}/api/decks`)).rejects.toBe(failure);
    expect(lines[1]).toMatch(
      /^f1 fetch end GET \/api\/decks TypeError ECONNRESET \d+ms$/
    );
  });

  it("redacts a token from a request target and an upstream fetch", async () => {
    const lines: string[] = [];
    const logged = logUpstream(
      async () => new Response(""),
      ORIGIN,
      (text) => lines.push(text)
    );
    await logged(`${ORIGIN}/api/public/decks/${TOKEN}/versions/3/cost`);
    expect(lines[0]).toBe(
      "f1 fetch start GET /api/public/decks/{redacted}/versions/3/cost"
    );
    expect(lines.join("\n")).not.toContain(TOKEN);
    for (const target of [
      `/api/social/invites/${TOKEN}`,
      `/api/pokemon/publications/${TOKEN}/visibility`,
      `/api/a-route-nobody-listed/${TOKEN}`,
      "/api/public/invites/shortword",
      "/api/unlisted/123456",
    ])
      expect(pathOnly(target)).not.toMatch(/Ab3|shortword|123456/);
  });

  it("keeps the route words and ids of ordinary paths", () => {
    for (const path of [
      "/api/location-tree",
      "/api/decks/0f8fad5b-d9cb-469f-a165-70867728950e/want-list",
      "/api/public/sitemap.xml",
      "/auth/callback/google",
      "/api/publications",
    ])
      expect(redact(path)).toBe(path);
  });

  it("leaves other origins alone, and drops a query from a request target", async () => {
    const lines: string[] = [];
    const logged = logUpstream(
      async () => new Response(""),
      ORIGIN,
      (text) => lines.push(text)
    );
    await logged("http://127.0.0.1:9999/token?code=secret");
    expect(lines).toEqual([]);
    expect(pathOnly("/auth/callback/google?code=secret")).toBe(
      "/auth/callback/google"
    );
  });
});
