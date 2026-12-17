// TEST ONLY. Loaded by scripts/ci.sh with `node --import tsx --import ./auth/testing/request-log/preload.ts`, after the
// OAuth fake: logs each request reaching the gateway (with the client's port, so a reused socket shows) and each
// upstream fetch.
import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import { logUpstream, pathOnly } from "./core.js";

const write = (text: string) =>
  console.log(`${new Date().toISOString()} gw ${text}`);
let count = 0;
subscribe("http.server.request.start", (message) => {
  const { request, response } = message as {
    request: IncomingMessage;
    response: ServerResponse;
  };
  const name = `q${++count}`;
  const what = `${request.method} ${pathOnly(request.url ?? "")}`;
  const started = performance.now();
  write(`${name} in ${what} port=${request.socket.remotePort}`);
  response.once("close", () =>
    write(
      `${name} closed ${what} ${response.writableFinished ? response.statusCode : "unanswered"} ${Math.round(performance.now() - started)}ms`
    )
  );
});
globalThis.fetch = logUpstream(
  globalThis.fetch.bind(globalThis),
  new URL(process.env.API_ORIGIN || "http://127.0.0.1:8000").origin
);
