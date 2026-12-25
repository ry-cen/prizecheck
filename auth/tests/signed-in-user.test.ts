import { expect, it } from "vitest";
import { serializeSignedCookie } from "better-call";
import { signedInUser } from "../src/signedInUser.js";

const DAY = 86_400;
const SECRET = "a made-up secret of a good length";
const TOKEN = "abcDEF123456abcDEF123456abcDEF12";
const settings = {
  secret: SECRET,
  authCookies: { sessionToken: { name: "better-auth.session_token" } },
  sessionConfig: { expiresIn: 30 * DAY, updateAge: DAY },
};
const cookie = (token = TOKEN, secret = SECRET) =>
  serializeSignedCookie("better-auth.session_token", token, secret);

/** Ask with these cookies, with a database whose session for TOKEN ends in `left` seconds. */
async function ask(cookies: string, left = 29.5 * DAY, name?: string) {
  const asked: unknown[] = [];
  const query = async (_: string, values: string[]) => {
    asked.push(...values);
    return {
      rows:
        values[0] === TOKEN
          ? [{ userId: "ann", expiresAt: new Date(Date.now() + left * 1000) }]
          : [],
    };
  };
  const answer = await signedInUser(
    name ? { ...settings, authCookies: { sessionToken: { name } } } : settings,
    { query } as never,
    cookies
  );
  return { answer, asked };
}

it("answers for one signed cookie of a session that is not due to be extended", async () => {
  const signed = await cookie();
  for (const cookies of [
    signed,
    `theme=dark; ${signed}; better-auth.dont_remember=x`,
    decodeURIComponent(signed),
  ])
    expect(await ask(cookies)).toEqual({
      answer: { user: { id: "ann" } },
      asked: [TOKEN],
    });
  const secure = "__Secure-better-auth.session_token";
  expect(
    (
      await ask(
        signed.replace("better-auth.session_token", secure),
        DAY * 29.5,
        secure
      )
    ).answer
  ).toEqual({ user: { id: "ann" } });
});

it("never asks the database about a cookie that is missing, forged, altered, doubled or oddly written", async () => {
  const signed = await cookie();
  const value = signed.split("=").slice(1).join("=");
  for (const cookies of [
    "",
    "theme=dark",
    "better-auth.session_token=",
    "better-auth.session_token=forged",
    `better-auth.session_token=${TOKEN}`,
    await cookie(TOKEN, "another secret"),
    signed.replace("abc", "abd"),
    `${signed}; ${signed}`,
    `better-auth.session_token=forged; ${signed}`,
    `${signed}; __Secure-better-auth.session_token=${value}`,
    `x-better-auth.session_token=${value}`,
    `__Secure-better-auth.session_token=${value}`,
    `better-auth.session_token="${value}"`,
    `better-auth.session_token=%61${value.slice(1)}`,
    `Better-Auth.session_token=${value}`,
  ])
    expect(await ask(cookies), cookies).toEqual({ answer: null, asked: [] });
});

it("leaves a session that is gone, over or due to be extended to Better Auth", async () => {
  expect(await ask(await cookie("anotherToken"))).toEqual({
    answer: null,
    asked: ["anotherToken"],
  });
  for (const left of [-1, 0, DAY, 29 * DAY - 1, 29 * DAY])
    expect((await ask(await cookie(), left)).answer, String(left)).toBeNull();
  expect((await ask(await cookie(), 29 * DAY + 5)).answer).not.toBeNull();
});

it("refuses, like Better Auth, while the database lacks what Better Auth needs", async () => {
  const query = async () => {
    throw new Error("must not be asked");
  };
  const missing = {
    ...settings,
    checkSchema: async () => {
      throw new Error("Database schema mismatch");
    },
  };
  await expect(
    signedInUser(missing, { query } as never, await cookie())
  ).rejects.toThrow("Database schema mismatch");
});
