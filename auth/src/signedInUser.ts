import { createHmac, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";

/** The parts of Better Auth's own settings this check shares with it (`auth.$context`), so the two can't drift apart. */
export type SessionSettings = {
  secret: string;
  authCookies: { sessionToken: { name: string } };
  sessionConfig: { expiresIn: number; updateAge: number };
  /** Throws while the database lacks a table or column Better Auth needs; nothing is waited for once it doesn't. */
  checkSchema?: () => Promise<unknown> | undefined;
};

/**
 * The signed-in collector of an /api/ request, by the rules of Better Auth's getSession but with one query instead of its two
 * and without its request pipeline, which cost more than anything else the gateway does. Like getSession it reads the
 * session on every request, so a sign-out or a deleted account counts from the next one.
 *
 * It only ever says yes to the plain case: one session cookie with a valid signature, whose session has not expired and
 * is not due to be extended. Null means ask getSession, which refuses, extends or cleans up.
 */
export async function signedInUser(
  settings: SessionSettings,
  pool: Pick<Pool, "query">,
  cookies: string
): Promise<{ user: { id: string } } | null> {
  await settings.checkSchema?.();
  const token = signedToken(settings, cookies);
  if (!token) return null;
  const { rows } = await pool.query<{ userId: string; expiresAt: Date }>(
    'SELECT s."userId", s."expiresAt" FROM "session" s JOIN "user" u ON u.id = s."userId" WHERE s.token = $1',
    [token]
  );
  if (!rows[0]) return null;
  const { expiresIn, updateAge } = settings.sessionConfig;
  const left = rows[0].expiresAt.getTime() - Date.now();
  return left > 0 && left > (expiresIn - updateAge) * 1000
    ? { user: { id: rows[0].userId } }
    : null;
}

function signedToken(
  settings: SessionSettings,
  cookies: string
): string | null {
  const name = settings.authCookies.sessionToken.name;
  // Which of two cookies counts, and how an odd one is read, is left to Better Auth.
  if (cookies.split("session_token").length !== 2) return null;
  const pair = cookies
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  const signed = pair
    ?.slice(name.length + 1)
    .replaceAll("%2B", "+")
    .replaceAll("%2F", "/")
    .replaceAll("%3D", "=")
    .match(/^([A-Za-z0-9]+)\.([A-Za-z0-9+/]{43}=)$/);
  if (!signed) return null;
  const expected = createHmac("sha256", settings.secret)
    .update(signed[1])
    .digest();
  return timingSafeEqual(expected, Buffer.from(signed[2], "base64"))
    ? signed[1]
    : null;
}
