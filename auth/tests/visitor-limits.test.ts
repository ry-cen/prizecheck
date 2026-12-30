import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createNativeRateLimits } from "../src/nativeRateLimits.js";
import { createRateLimits } from "../src/rateLimits.js";
import { startGateway, type TestGateway } from "./support/oauth-gateway.js";

// Who each sign-in limit counts. The email-code and sign-in start limits run through the real gateway, which trusts
// this test's x-real-ip; the others run on the same database.
let gateway: TestGateway;
beforeAll(async () => {
  gateway = await startGateway({
    env: {
      SIGNUP_MODE: "local-public",
      EMAIL_SIGN_IN: "on",
      TRUSTED_PROXY_IPS: "127.0.0.1",
    },
  });
}, 60_000);
afterAll(() => gateway?.stop(), 30_000);
beforeEach(async () => {
  await gateway.pool.query(
    "DELETE FROM auth_send_event; DELETE FROM auth_rate_event; DELETE FROM native_rate_event"
  );
});

const post = (path: string, from: string, body: object) =>
  fetch(gateway.base + path, {
    method: "POST",
    headers: {
      origin: gateway.base,
      "content-type": "application/json",
      "x-real-ip": from,
    },
    body: JSON.stringify(body),
  });

/** The code last sent to `email`, or undefined. */
function codeFor(email: string): string | undefined {
  let mail = "";
  try {
    mail = readFileSync(gateway.mailFile, "utf8").trim();
  } catch {
    // No mail was sent yet.
  }
  return mail
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { email: string; otp: string })
    .findLast((sent) => sent.email === email)?.otp;
}

let people = 0;
/** A new person asks for a code from `from`: what they are told, and whether a code was sent. */
async function askForCode(from: string) {
  const email = `person-${++people}@example.test`;
  const response = await post("/auth/request-code", from, { email });
  return {
    email,
    told: [response.status, await response.text()],
    sent: codeFor(email) !== undefined,
  };
}

type Limit = {
  name: string;
  table: "auth_send_event" | "auth_rate_event" | "native_rate_event";
  max: number;
  /** Whether one more from this address is allowed. */
  take: (from: string) => Promise<boolean>;
};
const web = () => createRateLimits(gateway.pool, 100);
const native = createNativeRateLimits();
const LIMITS: Limit[] = [
  {
    name: "email codes",
    table: "auth_send_event",
    max: 20,
    take: async (from) => (await askForCode(from)).sent,
  },
  {
    name: "sign-in and link starts",
    table: "auth_rate_event",
    max: 60,
    take: async (from) => {
      const response = await fetch(`${gateway.base}/auth/sign-in/google`, {
        redirect: "manual",
        headers: { "x-real-ip": from },
      });
      return !response.headers.get("location")!.includes("too_many_sign_ups");
    },
  },
  {
    name: "account creations",
    table: "auth_rate_event",
    max: 10,
    take: (from) => web().allowSignup(from),
  },
  {
    name: "native approvals",
    table: "native_rate_event",
    max: 20,
    take: (from) => native.allowNativeApprove(gateway.pool, from),
  },
  {
    name: "native code exchanges",
    table: "native_rate_event",
    max: 30,
    take: (from) => native.allowNativeToken(gateway.pool, from),
  },
];

describe.each(LIMITS)("$name", ({ table, max, take }) => {
  it.each([
    {
      visitor: "an IPv6 network",
      addresses: ["2001:db8:1:2::1", "2001:db8:1:2:abcd:1:2:3"],
      neighbour: "2001:db8:1:3::1",
    },
    {
      visitor: "an IPv4 address",
      addresses: ["203.0.113.5", "::ffff:cb00:7105"],
      neighbour: "::ffff:cb00:7106",
    },
  ])(
    "counts $visitor as one visitor, and its neighbour apart",
    async ({ addresses: [one, other], neighbour }) => {
      expect(await take(one)).toBe(true);
      const kind = table === "auth_send_event" ? "email_key" : "kind";
      await gateway.pool.query(
        `INSERT INTO ${table}(${kind},ip_key)
         SELECT ${kind},ip_key FROM ${table}, generate_series(1,$1)`,
        [max - 2]
      );
      expect(await take(other)).toBe(true);
      expect([await take(one), await take(other)]).toEqual([false, false]);
      expect(await take(neighbour)).toBe(true);
    }
  );
});

it("tells someone over the email-code limit the same as everyone else", async () => {
  const first = await askForCode("2001:db8:1:2::1");
  await gateway.pool.query(
    `INSERT INTO auth_send_event(email_key,ip_key)
     SELECT 'other-'||n,ip_key FROM auth_send_event, generate_series(1,19) n`
  );
  const refused = await askForCode("2001:db8:1:2::2");
  expect([first.sent, refused.sent]).toEqual([true, false]);
  expect(refused.told).toEqual(first.told);
});

// Better Auth's own limiter runs only under NODE_ENV=production, so it isn't covered here.
it.each([
  ["an IPv6 network", (n: number) => `2001:db8:1:2::${n}`],
  ["an IPv4 address", () => "203.0.113.5"],
])(
  "lets five people sharing %s sign in by email within the gateway's limits",
  async (_, address) => {
    for (const n of [1, 2, 3, 4, 5]) {
      const { email } = await askForCode(address(n));
      const verified = await post("/auth/verify-code", address(n), {
        email,
        code: codeFor(email),
      });
      expect(verified.status).toBe(200);
    }
  }
);
