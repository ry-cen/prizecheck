import { test, expect, type Locator, type Page } from "@playwright/test";
import { signInAsOwner } from "./support/sign-in";
import { expectPageChecks } from "./support/page-check";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";

const OWNER_EMAIL = process.env.OWNER_EMAIL || "owner@example.test";
const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const EVIDENCE = "https://example.org/metadata-evidence";

/** Furret under the shipped matching rule v1: `quarantine` leaves the normal Edition quarantined. */
function seed(quarantine: boolean) {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `from test_catalog import reset_catalog
from test_catalog_metadata import Records
from test_catalog_reconciliation import run
from test_catalog_targets import card
from app.main import connect
from app.catalog_targets import MATCHING, activate_rule
reset_catalog()
# reset_catalog replaces card data, but intentionally preserves application rule activation.
# This fixture owns its initial rule state before importing the first record, too.
with connect() as conn:
    conn.execute("UPDATE catalog_rule_state SET activation_id=NULL")
run(Records(card(1)))
if ${quarantine ? "True" : "False"}:
    with connect() as conn, conn.transaction():
        conn.execute("INSERT INTO inventory_owner(user_id) VALUES ('seed-maintainer') ON CONFLICT DO NOTHING")
        activate_rule(conn, MATCHING, 1, 'seed-maintainer', 'https://example.org/rule', 'Reviewed against the target')
    with connect() as conn:
        conn.execute("UPDATE catalog_rule_state SET activation_id=NULL WHERE kind=%s", (MATCHING,))
    changed = card(1)
    changed['variants_detailed'][0]['pricing']['tcgplayer']['normal']['productId'] = 999
    run(Records(changed))
    from test_catalog_targets import metadata
    assert (metadata()[1]['normal']['mapping_state'], metadata()[1]['normal']['mapping_reason']) == ('quarantined', 'candidate_changed')
    with connect() as conn, conn.transaction():
        activate_rule(conn, MATCHING, 1, 'seed-maintainer', 'https://example.org/rule', 'Reviewed against the target')
    assert (metadata()[1]['normal']['mapping_state'], metadata()[1]['normal']['mapping_reason']) == ('quarantined', 'candidate_changed')`,
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function signIn(page: Page) {
  await pool.query("DELETE FROM auth_send_event");
  await signInAsOwner(page, "/collection");
  await expect(
    page.getByRole("navigation", { name: "Main views" })
  ).toBeVisible();
}

const userId = async () =>
  (await pool.query('SELECT id FROM "user" WHERE email=$1', [OWNER_EMAIL]))
    .rows[0].id as string;

/** The one verified account is the maintainer when bound, an ordinary collector otherwise. */
async function setMaintainer(isMaintainer: boolean) {
  await pool.query("DELETE FROM owner_binding");
  const id = await userId();
  await pool.query(
    "INSERT INTO inventory_owner(user_id) VALUES($1) ON CONFLICT DO NOTHING",
    [id]
  );
  if (isMaintainer)
    await pool.query(
      "INSERT INTO owner_binding(singleton,user_id) VALUES(true,$1)",
      [id]
    );
}

const normal = async () =>
  (
    await pool.query(
      `SELECT e.id,e.printing_id,m.mapping_state,m.mapping_reason,m.product_id,m.quote_variant,m.public_revision
       FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
       JOIN catalog_edition_metadata m ON m.edition_id=e.id
       WHERE p.source_id='meta-1' AND e.descriptor::text LIKE '%normal%'`
    )
  ).rows[0];

/** Opens Card reports from the main views and returns its Card details table (#774). */
async function openCardDetails(page: Page) {
  await page
    .getByRole("navigation", { name: "Main views" })
    .getByRole("link", { name: "Card Reports", exact: true })
    .click();
  return page.getByRole("region", { name: "Card Details", exact: true });
}

async function openOwnerReview(page: Page) {
  await page.reload();
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Owner Controls" }).click();
  await page.getByRole("tab", { name: /^Metadata/ }).click();
  return page.getByRole("region", { name: "Catalog Metadata Review" });
}

/** Opens the review card of the queue row holding every one of `texts` (#168: the queue is a table, and
 * Review opens the card in a row under it), and returns the card. */
async function openItem(review: Locator, ...texts: string[]) {
  let row = review
    .getByRole("region", { name: "Metadata targets" })
    .getByRole("row");
  for (const text of texts) row = row.filter({ hasText: text });
  await row.getByRole("button", { name: /^Review / }).click();
  const card = review.getByRole("article");
  await expect(card.getByLabel("Review Reason")).toBeFocused();
  return card;
}

/** Files a marketplace report as the signed-in user. A decided target leaves the queue, and a new report
 * brings it back, so its folded decision history can be read. */
async function reportEdition(
  page: Page,
  target: { id: string; printing_id: string },
  note: string
) {
  const response = await page.request.post(
    `${ORIGIN}/api/catalog/metadata-reports`,
    {
      headers: { origin: ORIGIN },
      data: {
        target: "marketplace",
        issue: "incorrect",
        printing_id: target.printing_id,
        edition_id: target.id,
        proposed: { product_id: 4321 },
        note,
      },
    }
  );
  expect(response.status()).toBe(201);
}

const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });

test.beforeEach(async () => {
  await pool.query("DELETE FROM catalog_metadata_report");
});
test.afterEach(async () => {
  await pool.query("DELETE FROM catalog_metadata_report");
  await pool.query("UPDATE catalog_rule_state SET activation_id=NULL");
});
test.afterAll(async () => {
  await pool.end();
});

test("the metadata fixture starts unverified after a predecessor activated matching", async () => {
  // Model a preceding spec on the same stack, without relying on a lucky file/worker order.
  execFileSync(
    ".venv/bin/python",
    ["-c", "from test_prices import ui_world\nui_world()"],
    {
      env: { ...process.env, PYTHONPATH: "api:api/tests" },
    }
  );
  expect(
    (
      await pool.query(
        "SELECT activation_id FROM catalog_rule_state WHERE kind='marketplace_matching'"
      )
    ).rows[0].activation_id
  ).not.toBeNull();
  seed(false);
  expect((await normal()).mapping_state).toBe("unverified");
});

test.describe("collector report and approval", () => {
  test.beforeAll(() => seed(false));
  test("collector reports an Edition mapping, nothing changes until the maintainer approves it", async ({
    page,
  }) => {
    await signIn(page);
    await setMaintainer(false);
    const before = await normal();
    const outboxBefore = (
      await pool.query("SELECT count(*)::int AS n FROM catalog_public_outbox")
    ).rows[0].n;

    await page.reload();
    await page.getByRole("link", { name: "Catalog", exact: true }).click();
    // A Catalog tile opens the card popup (#174): pick the Edition, then the footer's Report a Problem menu.
    await page
      .getByRole("searchbox", { name: "Search the Catalog" })
      .fill("Furret");
    await page
      .getByRole("region", { name: "Catalog results" })
      .getByRole("button", { name: /^Furret,/ })
      .first()
      .click();
    const popup = page.getByRole("dialog", { name: "Furret" });
    await popup
      .getByRole("group", { name: "Editions" })
      .getByRole("button", { name: /^Normal/ })
      .click();
    await popup.getByRole("button", { name: "Report a Problem" }).click();
    await popup.getByRole("menuitem", { name: "This Edition" }).click();
    const form = page.getByRole("region", { name: "Report Card Details" });
    await form.getByLabel("What Needs Fixing").selectOption("marketplace");
    await form.getByLabel("Correct Product Number").fill("4321");
    await form.getByLabel("Correct Price Variant").fill("normal");
    await form.getByLabel("Evidence Link").fill(EVIDENCE);
    await form.getByLabel("Note").fill("Wrong product listed");
    await form.getByRole("button", { name: "Send Report" }).click();
    await expect(form.getByRole("status")).toContainText(
      "Submitted for owner review; nothing changes until approved. Follow it under Card Reports."
    );
    // The collector follows the report under Card reports (#774).
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Furret" })).toBeHidden();
    const mine = await openCardDetails(page);
    await expect(mine.getByRole("columnheader")).toHaveText([
      "What Needs Fixing",
      "Issue",
      "Proposed",
      "Status",
      "Sent",
      "Owner Response",
      "Reply",
    ]);
    await expect(mine.getByRole("row").nth(1).getByRole("cell")).toHaveText([
      "Price Match",
      "Incorrect",
      "Product Number: 4321, Price Variant: normal",
      "Pending",
      /\d{4}/,
      "—",
      "",
    ]);
    await expect(page.getByRole("main")).not.toHaveText(/metadata/i, {
      useInnerText: true,
    });
    // At phone width the Card details table scrolls inside its own box, never the page.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 375, height: 812 });
    await expect
      .poll(() => mine.evaluate((box) => box.scrollWidth > box.clientWidth))
      .toBe(true);
    await expectPageChecks(page, "Card reports, Card details (phone)");
    await page.setViewportSize(desktop);

    // The report is unapproved input: no state, revision or delivery changed.
    expect(await normal()).toEqual(before);
    expect(
      (await pool.query("SELECT count(*)::int AS n FROM catalog_public_outbox"))
        .rows[0].n
    ).toBe(outboxBefore);

    // A collector can neither see nor call the review surface.
    await page.getByRole("button", { name: "Account" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Owner Controls" })
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.goto(`${ORIGIN}/owner`);
    await expect(
      page.getByRole("navigation", { name: "Main views" })
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Catalog Metadata Review" })
    ).toHaveCount(0);
    expect(
      (
        await page.request.get(`${ORIGIN}/api/admin/catalog-metadata/queue`)
      ).status()
    ).toBe(403);

    // The maintainer reviews it and approves a mapping.
    await setMaintainer(true);
    const review = await openOwnerReview(page);
    const item = await openItem(review, "Furret", "normal");
    await expect(item).toContainText("unverified");
    await expect(item).toContainText("1 linked report");
    await item
      .getByRole("combobox", { name: /^Decision/ })
      .selectOption("correct");
    await item.getByLabel("Product ID", { exact: true }).fill("4321");
    await item.getByLabel("Quote Variant", { exact: true }).fill("normal");
    await item.getByLabel("Review Evidence URL").fill(EVIDENCE);
    await item
      .getByLabel("Review Reason")
      .fill("Product page matches the card");
    const decided = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("catalog-metadata/decisions")
    );
    await item.getByRole("button", { name: "Confirm Decision" }).click();
    // A confirmed decision removes the row and says what happened in a toast (#168).
    await expect(notifications(page)).toContainText(
      "Decision recorded: verified"
    );
    const decision = await (await decided).json();
    // Publication is best effort within a two-second request budget. The toast must report the actual result,
    // and the detached delivery must still finish; a pending response is not a different decision.
    await expect(notifications(page)).toContainText(
      `Public delivery: ${decision.public_delivery}`
    );
    await expect
      .poll(
        async () =>
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM catalog_public_outbox WHERE delivered_at IS NULL"
            )
          ).rows[0].n
      )
      .toBe(0);
    await expect(item).toHaveCount(0);

    const after = await normal();
    expect(after).toMatchObject({
      mapping_state: "verified",
      product_id: "4321",
      quote_variant: null, // the source's "normal" block holds another product, so the correction is unpriced
    });
    expect(
      (await pool.query("SELECT status FROM catalog_metadata_report")).rows
    ).toEqual([{ status: "approved" }]);

    // The history panel carries the provenance of the decision. The decided Edition left the queue, so a
    // follow-up report brings it back.
    await reportEdition(page, after, "Follow-up");
    const reopened = await openItem(
      await openOwnerReview(page),
      "Furret",
      "normal"
    );
    await reopened.getByRole("button", { name: "Show History" }).click();
    const history = reopened.getByRole("region", { name: "Decision History" });
    await expect(history).toContainText("correct");
    await expect(history).toContainText(await userId());
    await expect(history).toContainText(EVIDENCE);
    await expect(history).toContainText("Product page matches the card");
    await expect(history).toContainText("product id 4321");
    // No matching rule was active, so the decision retains none.
    await expect(history).toContainText("No rule");

    // The collector now sees the outcome on their report.
    await setMaintainer(false);
    await page.reload();
    await expect(await openCardDetails(page)).toContainText("Approved");
  });
});

test("a stale evidence digest is refused, then succeeds after reloading the evidence", async ({
  page,
}) => {
  seed(false);
  await signIn(page);
  await setMaintainer(true);
  const target = await normal();
  // Open a queue entry through a report, then change the evidence underneath the maintainer. The first report
  // goes in before the tab opens, so the tab's own read is issued after it.
  const first = await page.request.post(
    `${ORIGIN}/api/catalog/metadata-reports`,
    {
      headers: { origin: ORIGIN },
      data: {
        target: "marketplace",
        issue: "missing",
        printing_id: target.printing_id,
        edition_id: target.id,
        proposed: { product_id: 777 },
        note: "first",
      },
    }
  );
  expect(first.status()).toBe(201);
  const review = await openOwnerReview(page);
  const item = await openItem(review, "normal");
  await expect(item).toContainText("1 linked report");
  // Wait for the refresh to answer, so the second report lands after the evidence the maintainer is shown.
  const refresh = page.waitForRequest(
    (request) =>
      request.url().includes("/api/pokemon/admin/catalog-metadata/queue") &&
      request.method() === "GET"
  );
  await review.getByRole("button", { name: "Refresh Queue" }).click();
  await (await refresh).response();
  const second = await page.request.post(
    `${ORIGIN}/api/catalog/metadata-reports`,
    {
      headers: { origin: ORIGIN },
      data: {
        target: "marketplace",
        issue: "incorrect",
        printing_id: target.printing_id,
        edition_id: target.id,
        proposed: { product_id: 778 },
        note: "second",
      },
    }
  );
  expect(second.status()).toBe(201);

  await item
    .getByRole("combobox", { name: /^Decision/ })
    .selectOption("correct");
  await item.getByLabel("Product ID", { exact: true }).fill("777");
  await item.getByLabel("Review Evidence URL").fill(EVIDENCE);
  await item.getByLabel("Review Reason").fill("Reviewed the first report");
  await item.getByRole("button", { name: "Confirm Decision" }).click();
  await expect(item.getByRole("alert")).toContainText("Evidence changed");
  await expect((await normal()).mapping_state).toBe("unverified");

  await item.getByRole("button", { name: "Reload Evidence" }).click();
  await expect(item).toContainText("2 linked reports");
  await expect(item.getByRole("alert")).toHaveCount(0);
  // The form keeps the maintainer's entries.
  await item.getByRole("button", { name: "Confirm Decision" }).click();
  await expect(notifications(page)).toContainText("Decision recorded");
  await expect(item).toHaveCount(0);
  expect((await normal()).mapping_state).toBe("verified");
  expect(
    (await pool.query("SELECT status FROM catalog_metadata_report")).rows.map(
      (row) => row.status
    )
  ).toEqual(["approved", "approved"]);
});

test("a maintainer-cleared quarantine is visible in the public record after delivery", async ({
  page,
}) => {
  seed(true);
  await signIn(page);
  await setMaintainer(true);
  const quarantined = await normal();
  expect(quarantined).toMatchObject({
    mapping_state: "quarantined",
    mapping_reason: "candidate_changed",
  });
  const review = await openOwnerReview(page);
  const item = await openItem(review, "Furret", "normal");
  await expect(item).toContainText("quarantined");
  await expect(item).toContainText("candidate_changed");
  await expect(item).toContainText("Source Value");
  await expect(item).toContainText("999");
  await item
    .getByRole("combobox", { name: /^Decision/ })
    .selectOption("correct");
  await item.getByLabel("Product ID", { exact: true }).fill("4321");
  await item.getByLabel("Quote Variant", { exact: true }).fill("normal");
  await item.getByLabel("Review Evidence URL").fill(EVIDENCE);
  await item.getByLabel("Review Reason").fill("Source change checked by hand");
  await item.getByRole("button", { name: "Confirm Decision" }).click();
  await expect(notifications(page)).toContainText(
    "Decision recorded: verified"
  );
  await expect(notifications(page)).toContainText("Public delivery: delivered");
  await expect(item).toHaveCount(0);

  const published = JSON.parse(
    execFileSync(
      ".venv/bin/python",
      [
        "-c",
        `import json,time
from app.main import connect
from app.core.publications.public_projection import public_record_store
from app.core.publications.public_records import catalog_edition_key
with connect() as conn:
    ref=conn.execute("SELECT public_ref FROM catalog_edition WHERE id=%s",('${quarantined.id}',)).fetchone()['public_ref']
key=catalog_edition_key(ref)
print(json.dumps(public_record_store().read_records([key],deadline=time.monotonic()+5).records[key].value['marketplace']))`,
      ],
      { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
    ).toString()
  );
  expect(JSON.stringify(published)).toContain("verified");
  expect(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM catalog_public_outbox WHERE target_id=$1 AND delivered_at IS NULL",
        [quarantined.id]
      )
    ).rows[0].n
  ).toBe(0);

  // The decision kept the active matching rule. The decided Edition left the queue; a follow-up report
  // brings it back with its folded history.
  await reportEdition(page, quarantined, "Follow-up");
  const reopened = await openItem(
    await openOwnerReview(page),
    "Furret",
    "normal"
  );
  await reopened.getByRole("button", { name: "Show History" }).click();
  await expect(
    reopened.getByRole("region", { name: "Decision History" })
  ).toContainText("Rule: marketplace_matching v1");
});

const printingRow = async () =>
  (
    await pool.query(
      `SELECT p.id,m.live_state,m.live_identity FROM catalog_printing p
       JOIN catalog_printing_metadata m ON m.printing_id=p.id WHERE p.source_id='meta-1'`
    )
  ).rows[0];

/** Activates the Live rule v1 the way a test seed does: synchronously, in one transaction. */
function activateLiveRule() {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `from app.main import connect
from app.catalog_targets import LIVE, activate_rule
with connect() as conn, conn.transaction():
    conn.execute("INSERT INTO inventory_owner(user_id) VALUES ('seed-maintainer') ON CONFLICT DO NOTHING")
    activate_rule(conn, LIVE, 1, 'seed-maintainer', 'https://example.org/rule', 'Reviewed against the target')`,
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

/** Moves the normal Edition's product with no matching rule active, then restores the rule (ADR 0025). */
function quarantineNormalEdition() {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `from test_catalog_metadata import Records
from test_catalog_reconciliation import run
from test_catalog_targets import card
from app.main import connect
from app.catalog_targets import MATCHING, activate_rule
with connect() as conn, conn.transaction():
    conn.execute("INSERT INTO inventory_owner(user_id) VALUES ('seed-maintainer') ON CONFLICT DO NOTHING")
    activate_rule(conn, MATCHING, 1, 'seed-maintainer', 'https://example.org/rule', 'Reviewed against the target')
with connect() as conn:
    conn.execute("UPDATE catalog_rule_state SET activation_id=NULL WHERE kind=%s", (MATCHING,))
changed = card(1)
changed['variants_detailed'][0]['pricing']['tcgplayer']['normal']['productId'] = 999
run(Records(changed))
from test_catalog_targets import metadata
assert (metadata()[1]['normal']['mapping_state'], metadata()[1]['normal']['mapping_reason']) == ('quarantined', 'candidate_changed')
with connect() as conn, conn.transaction():
    activate_rule(conn, MATCHING, 1, 'seed-maintainer', 'https://example.org/rule', 'Reviewed against the target')
assert (metadata()[1]['normal']['mapping_state'], metadata()[1]['normal']['mapping_reason']) == ('quarantined', 'candidate_changed')`,
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function reportLive(page: Page, printingId: string) {
  const response = await page.request.post(
    `${ORIGIN}/api/catalog/metadata-reports`,
    {
      headers: { origin: ORIGIN },
      data: {
        target: "live",
        issue: "missing",
        printing_id: printingId,
        proposed: { set_code: "dab" },
        note: "Live identity is missing",
      },
    }
  );
  expect(response.status()).toBe(201);
}

test("quarantining the Edition mapping leaves a reviewed Live identity eligible", async ({
  page,
}) => {
  seed(false);
  await signIn(page);
  await setMaintainer(true);
  const printing = await printingRow();
  await reportLive(page, printing.id);
  // Activate the Live rule v1 (rules are applied by deploys now; the synchronous helper seeds it).
  activateLiveRule();
  // The activation changed the target's evidence, so reopen the review first.
  let review = await openOwnerReview(page);

  // A complete Live correction; the set code is normalised to upper case.
  const item = await openItem(review, "Furret", "Live identity");
  await item
    .getByRole("combobox", { name: /^Decision/ })
    .selectOption("correct");
  await item.getByLabel("Live Name").fill("Furret");
  await item.getByLabel("Live Set Code").fill("dab");
  await item.getByLabel("Live Collector Number").fill("1");
  await item.getByLabel("Review Evidence URL").fill(EVIDENCE);
  await item.getByLabel("Review Reason").fill("Printed identity checked");
  await item.getByRole("button", { name: "Confirm Decision" }).click();
  await expect(notifications(page)).toContainText(
    "Decision recorded: eligible"
  );
  await expect(item).toHaveCount(0);
  expect(await printingRow()).toMatchObject({
    live_state: "eligible",
    live_identity: {
      category: "Pokemon",
      name: "Furret",
      set_code: "DAB",
      number: "1",
    },
  });
  // The decided Printing left the queue; another Live report brings it back with its folded history.
  await reportLive(page, printing.id);
  const liveAgain = await openItem(
    await openOwnerReview(page),
    "Furret",
    "Live identity"
  );
  await liveAgain.getByRole("button", { name: "Show History" }).click();
  await expect(
    liveAgain.getByRole("region", { name: "Decision History" })
  ).toContainText("Rule: live_derivation v1");

  // Now the same Printing's Edition mapping is quarantined.
  quarantineNormalEdition();
  const edition = await normal();
  expect(edition).toMatchObject({
    mapping_state: "quarantined",
    printing_id: printing.id,
  });
  review = await openOwnerReview(page);
  await expect(
    review
      .getByRole("region", { name: "Metadata targets" })
      .getByRole("row")
      .filter({ hasText: "Furret" })
      .filter({ hasText: "normal" })
  ).toContainText("quarantined");
  const marketplaceApi = await page.request.get(
    `${ORIGIN}/api/admin/catalog-metadata/editions/${edition.id}`
  );
  expect((await marketplaceApi.json()).state).toBe("quarantined");
  // Live is independent: still eligible in the database and in the maintainer API.
  expect((await printingRow()).live_state).toBe("eligible");
  const liveApi = await page.request.get(
    `${ORIGIN}/api/admin/catalog-metadata/printings/${printing.id}`
  );
  expect((await liveApi.json()).state).toBe("eligible");
});

test("a request for information round-trips through the collector back to the maintainer queue", async ({
  page,
}) => {
  seed(false);
  await signIn(page);
  await setMaintainer(true);
  const target = await normal();
  const created = await page.request.post(
    `${ORIGIN}/api/catalog/metadata-reports`,
    {
      headers: { origin: ORIGIN },
      data: {
        target: "marketplace",
        issue: "incorrect",
        printing_id: target.printing_id,
        edition_id: target.id,
        proposed: { product_id: 4321 },
        evidence_url: "https://example.org/listing",
        note: "Original note",
      },
    }
  );
  expect(created.status()).toBe(201);
  const reportId = (await created.json()).id as string;
  const review = await openOwnerReview(page);
  const item = await openItem(review, "Furret", "normal");
  // The maintainer can read what was reported, and the link cannot leak the opener.
  await expect(item).toContainText("Note: Original note");
  await expect(item).toContainText("product id 4321");
  const link = item.getByRole("link", { name: "https://example.org/listing" });
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(link).toHaveAttribute("href", "https://example.org/listing");
  await item.getByLabel("Review Reason").fill("Which listing did you mean?");
  await item
    .getByRole("button", { name: /Ask reporter for information/ })
    .click();
  await expect(item).toContainText("Information requested from the reporter.");
  expect(
    (
      await pool.query(
        "SELECT status FROM catalog_metadata_report WHERE id=$1",
        [reportId]
      )
    ).rows[0].status
  ).toBe("needs_info");

  // The collector sees the request and answers it.
  await setMaintainer(false);
  await page.reload();
  const mine = await openCardDetails(page);
  const row = mine
    .getByRole("row")
    .filter({ hasText: "Which listing did you mean?" });
  await expect(row).toContainText("Needs information");
  await row.getByRole("button", { name: "Reply" }).click();
  const conversation = page.getByRole("group", {
    name: "Conversation about Price Match",
  });
  await expect(conversation).toContainText("Original note");
  const reply = conversation.getByLabel("Additional Information");
  await expect(reply).toBeFocused();
  await reply.fill("The TCGplayer listing 4321");
  await conversation.getByRole("button", { name: "Send Information" }).click();
  await expect(page.getByRole("main").getByRole("status")).toHaveText(
    "Information sent to the owner."
  );
  await expect(conversation).toHaveCount(0);
  await expect(row).toContainText("Pending");
  await expect(row.getByRole("button", { name: "Reply" })).toHaveCount(0);
  expect(
    (
      await pool.query(
        "SELECT status,note FROM catalog_metadata_report WHERE id=$1",
        [reportId]
      )
    ).rows[0]
  ).toEqual({ status: "pending", note: "The TCGplayer listing 4321" });

  // The answered report is back in the maintainer queue.
  await setMaintainer(true);
  const again = await openItem(await openOwnerReview(page), "Furret", "normal");
  await expect(again).toContainText("Note: The TCGplayer listing 4321"); // the reply is readable
  const queue = await page.request.get(
    `${ORIGIN}/api/admin/catalog-metadata/queue`
  );
  const items = (await queue.json()).items as { report_ids: string[] }[];
  expect(items.some((entry) => entry.report_ids.includes(reportId))).toBe(true);
});

test("a decision that leaves a linked report open keeps the row, with its report count", async ({
  page,
}) => {
  seed(false);
  await signIn(page);
  await setMaintainer(true);
  const target = await normal();
  await reportEdition(page, target, "Left open on purpose");
  const review = await openOwnerReview(page);
  const item = await openItem(review, "Furret", "normal");
  await item.getByLabel("Close Linked Reports with This Decision").uncheck();
  await item.getByLabel("Product ID", { exact: true }).fill("4321");
  await item.getByLabel("Quote Variant", { exact: true }).fill("normal");
  await item.getByLabel("Review Evidence URL").fill(EVIDENCE);
  await item.getByLabel("Review Reason").fill("Mapping is right, report stays");
  await item.getByRole("button", { name: "Confirm Decision" }).click();

  await expect(notifications(page)).toContainText(
    "Decision recorded: verified"
  );
  // The report is still open, so the target stays queued: the card folds and the row keeps its count.
  await expect(item).toHaveCount(0);
  const row = review
    .getByRole("region", { name: "Metadata targets" })
    .getByRole("row")
    .filter({ hasText: "Furret" })
    .filter({ hasText: "normal" });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("cell").nth(3)).toHaveText("1");
  const reopen = row.getByRole("button", { name: /^Review / });
  await expect(reopen).toHaveAttribute("aria-expanded", "false");
  await expect(reopen).toBeFocused();
  expect(
    (await pool.query("SELECT status FROM catalog_metadata_report")).rows
  ).toEqual([{ status: "pending" }]);
});
