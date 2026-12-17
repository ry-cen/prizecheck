// TEST ONLY. Timed lines for the test stack's gateway (#916). Paths are logged without their query strings and with
// tokens redacted; no header, cookie or body is read.

// The same rule as api/tests/request_log_fixture/logged_app.py: the CI logs are public artifacts, so a path segment is
// kept only when it can't be a token (a route word, up to four digits or a UUID), and whatever follows the segments
// known to precede a token is redacted too.
const PLAIN = /^[a-z]+(?:[._-][a-z]+)*$/;
const ID =
  /^(?:[0-9]{1,4}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export const redact = (path: string) => {
  const segments = path.split("/");
  return segments
    .map((segment, index) => {
      const previous = segments[index - 1];
      const secret =
        previous === "invites" ||
        previous === "publications" ||
        (previous === "decks" && segments[index - 2] === "public");
      const safe =
        !segment ||
        (!secret &&
          (ID.test(segment) || (segment.length < 32 && PLAIN.test(segment))));
      return safe ? segment : "{redacted}";
    })
    .join("/");
};

export const pathOnly = (target: string) => redact(target.split(/[?#]/, 1)[0]);

const line = (text: string) =>
  console.log(`${new Date().toISOString()} gw ${text}`);

/** `fetch`, logging a line when a request to `origin` starts and one when it answers or fails. */
export function logUpstream(
  inner: typeof fetch,
  origin: string,
  write: (text: string) => void = line
): typeof fetch {
  let count = 0;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin) return inner(input, init);
    const name = `f${++count}`;
    const request = `${init?.method ?? "GET"} ${redact(url.pathname)}`;
    const started = performance.now();
    const elapsed = () => `${Math.round(performance.now() - started)}ms`;
    write(`${name} fetch start ${request}`);
    try {
      const response = await inner(input, init);
      write(`${name} fetch end ${request} ${response.status} ${elapsed()}`);
      return response;
    } catch (error) {
      const { name: kind, cause } = error as Error & {
        cause?: { code?: string; name?: string };
      };
      write(
        `${name} fetch end ${request} ${kind} ${cause?.code ?? cause?.name ?? "-"} ${elapsed()}`
      );
      throw error;
    }
  };
}
