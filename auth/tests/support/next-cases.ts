// What `next` may name, for both copies of the rule: the gateway's (auth/src/nextPath.ts) and the web app's
// (web/src/public/nextPath.ts). Each image is built from its own folder, so the two can't import one module; their
// tests run this table instead.

/** A `next` that is followed, and the address it becomes. */
export const FOLLOWED: readonly (readonly [next: string, lands: string])[] = [
  ["/decks", "/decks"],
  ["/collection?set=base", "/collection?set=base"],
  ["/workspace#top", "/workspace#top"],
  ["/riftbound#riftbound:search=knight", "/riftbound#riftbound:search=knight"],
  ["/decks/../catalog", "/catalog"],
  ["/catalog?q=a//b%2Fc", "/catalog?q=a//b%2Fc"],
  ["/apis", "/apis"],
  ["/authors", "/authors"],
];

/** A `next` that is refused, so signing in lands on /collection. */
export const REFUSED: readonly string[] = [
  "decks",
  "//evil.example/x",
  "/\\evil.example",
  "/\t/evil.example/x",
  "https://evil.example/x",
  "javascript:alert(1)",
  "/.//evil.example/login",
  "/x/..//evil.example/login",
  "/%2e//evil.example",
  "/./\\evil.example",
  "/x%2F..%2F%2Fevil.example",
  "/x%5Cevil.example",
  "/%zz",
  "/api",
  "/api/locations",
  "/API/locations",
  "/%61pi/x",
  "/decks/../api/locations",
  "/auth",
  "/auth/session",
  "/auth/sign-in/google",
  "/auth/link/google",
  "/%61uth/link/google",
  "/" + "a".repeat(2048),
];
