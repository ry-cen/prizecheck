import { test, expect, type Page } from "@playwright/test";
import { REFUSED } from "../../auth/tests/support/next-cases";

// The web-side safeDestination() guard: whatever `next` says, an email-code sign-in only ever lands on this origin.
// Mocked /auth/** in the review-fixes.spec.ts style, because the stacks run with email codes off.
const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";

async function mockEmailSignIn(page: Page) {
  let signedIn = false;
  await page.route("**/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/methods")
      return route.fulfill({ json: { providers: [], emailSignIn: true } });
    if (path === "/auth/request-code")
      return route.fulfill({ status: 202, json: {} });
    if (path === "/auth/verify-code") {
      signedIn = true;
      return route.fulfill({ status: 200, json: {} });
    }
    if (path === "/auth/session")
      return route.fulfill({
        json: { signedIn, userId: signedIn ? "owner" : null },
      });
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/**", (route) =>
    route.fulfill({
      status: /^\/api\/(pokemon\/)?admin/.test(
        new URL(route.request().url()).pathname
      )
        ? 403
        : 200,
      // One body for every read. The shell draws the Friends badge from its lists, and crashes without them.
      json: {
        locations: [],
        nodes: [],
        owner_revision: 1,
        friends: [],
        received: [],
        sent: [],
      },
    })
  );
}

async function signInByCode(page: Page) {
  await page.getByLabel("Email", { exact: true }).fill("owner@example.test");
  await page
    .getByRole("button", { name: "Email Me a Code", exact: true })
    .click();
  await page.getByLabel("Six-Digit Code").fill("123456");
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
}

// The positive control: a safe next is followed, even from a page that would otherwise reopen itself.
test("sign-in follows a safe next to /catalog", async ({ page }) => {
  await mockEmailSignIn(page);
  await page.goto(`${ORIGIN}/decks?next=%2Fcatalog`);
  await signInByCode(page);
  await expect(page).toHaveURL(`${ORIGIN}/catalog`);
});

// Two addresses of this site are documents of their own, so signing in loads them instead of showing this app's
// not-found page.
for (const [next, heading] of [
  ["/riftbound#riftbound:search=knight", "Riftbound"],
  ["/collection/scan", "Scanner"],
] as const) {
  test(`an email-code sign-in loads the page at ${next}`, async ({ page }) => {
    await mockEmailSignIn(page);
    await page.route(`${ORIGIN}${next.split("#")[0]}`, (route) =>
      route.fulfill({ contentType: "text/html", body: `<h1>${heading}</h1>` })
    );
    await page.goto(`${ORIGIN}/sign-in?next=${encodeURIComponent(next)}`);
    await signInByCode(page);
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await expect(page).toHaveURL(`${ORIGIN}${next}`);
  });
}

// Every other address is this app's, a mistyped one included, and opens without a page load.
for (const [next, lands] of [
  ["/catalog", "/catalog"],
  ["/decks/", "/decks"],
  ["/", "/collection"],
  ["/nonsense", "/nonsense"],
] as const) {
  test(`an email-code sign-in opens ${next} without loading the page again`, async ({
    page,
  }) => {
    await mockEmailSignIn(page);
    await page.goto(`${ORIGIN}/sign-in?next=${encodeURIComponent(next)}`);
    let loads = 0;
    page.on("request", (request) => {
      if (request.isNavigationRequest()) loads += 1;
    });
    await signInByCode(page);
    await expect(
      page.getByRole("navigation", { name: "Main views" })
    ).toBeVisible();
    await expect(page).toHaveURL(`${ORIGIN}${lands}`);
    expect(loads).toBe(0);
  });
}

// Each refusal starts on /decks, which signing in would otherwise reopen, so landing on /collection (the default)
// proves next was read and refused, not ignored. No document is asked for on the way, here or on another site.
for (const next of REFUSED) {
  test(`sign-in refuses next=${next.slice(0, 40)} and lands on /collection`, async ({
    page,
  }) => {
    await mockEmailSignIn(page);
    await page.goto(`${ORIGIN}/decks?next=${encodeURIComponent(next)}`);
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    await signInByCode(page);
    await expect(
      page.getByRole("navigation", { name: "Main views" })
    ).toBeVisible();
    await expect(page).toHaveURL(`${ORIGIN}/collection`);
    expect(documents).toEqual([]);
  });
}

// A signed-out visit to a Friend's Collection returns there after a provider sign-in.
test("a provider link at /friends/<Handle> carries that page as next", async ({
  page,
}) => {
  await page.route("**/auth/methods", (route) =>
    route.fulfill({
      json: {
        providers: [{ id: "google", name: "Google" }],
        emailSignIn: false,
      },
      headers: { "cache-control": "no-store" },
    })
  );
  await page.goto(`${ORIGIN}/friends/misty`);
  await expect(
    page.getByRole("link", { name: "Continue with Google" })
  ).toHaveAttribute("href", "/auth/sign-in/google?next=%2Ffriends%2Fmisty");
});

// At a Friend's Trade List the two ways differ today: an email code returns to the list, and a provider link carries
// no next, so a provider sign-in lands on the default page.
test("a Friend's Trade List is where an email-code sign-in returns, but no provider link's next", async ({
  page,
}) => {
  await mockEmailSignIn(page);
  await page.route("**/auth/methods", (route) =>
    route.fulfill({
      json: {
        providers: [{ id: "google", name: "Google" }],
        emailSignIn: true,
      },
      headers: { "cache-control": "no-store" },
    })
  );
  // The page says its reads failed; an empty answer would not be a Trade List.
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 503, json: {} })
  );
  await page.goto(`${ORIGIN}/friends/misty/trade-list`);
  await expect(
    page.getByRole("link", { name: "Continue with Google" })
  ).toHaveAttribute("href", "/auth/sign-in/google");
  await signInByCode(page);
  await expect(
    page.getByRole("heading", { name: "Friend's Trade List" })
  ).toBeVisible();
  await expect(page).toHaveURL(`${ORIGIN}/friends/misty/trade-list`);
});
