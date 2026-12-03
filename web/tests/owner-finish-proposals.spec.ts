// Ticket #705: Owner controls' TCGplayer finishes view. A Delta Reign-shaped catalog (one TCGdex normal variant per
// card) whose TCGplayer products also sell Reverse Holofoil, and one card TCGplayer sells only as Holofoil. The owner
// reviews the set, approves it in one decision, and the Editions are created or corrected and priced.
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { signInAsOwner as fakeSignInAsOwner } from "./support/sign-in";
import { expectPageChecks } from "./support/page-check";

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const OWNER_EMAIL = process.env.OWNER_EMAIL || "owner@example.test";

async function query<T = Record<string, unknown>>(
  sql: string,
  values: unknown[] = []
): Promise<T[]> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    return (await pool.query(sql, values)).rows as T[];
  } finally {
    await pool.end();
  }
}

/** Imports the two Delta Reign cards under matching rule v6, stores their TCGCSV rows and binds prices. */
function seedDeltaReign() {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `from test_catalog import reset_catalog
from test_catalog_reconciliation import run
from test_edition_proposals import SOURCE, CACTURNE, HERACROSS, GROUP
from app.main import connect
from app.games.pokemon.prices.catalog_targets import MATCHING, activate_rule
from app.games.pokemon.prices.price_binding import rebind
reset_catalog()
with connect() as conn, conn.transaction():
    conn.execute("TRUNCATE tcgplayer_product, tcgplayer_price, price_import RESTART IDENTITY")
    conn.execute("UPDATE catalog_rule_state SET activation_id=NULL")
    conn.execute("INSERT INTO inventory_owner(user_id) VALUES ('seed-maintainer') ON CONFLICT DO NOTHING")
    activate_rule(conn, MATCHING, 6, 'seed-maintainer', 'https://example.org/rule', 'Reviewed against the target')
run(SOURCE)
with connect() as conn:
    for product, name, number in ((CACTURNE, 'Cacturne', '005/103'), (HERACROSS, 'Heracross', '001/103')):
        conn.execute("INSERT INTO tcgplayer_product(product_id,group_id,name,number,number_key,seen_at,source_updated_at) "
                     "VALUES (%s,%s,%s,%s,%s,now(),now())", (product, GROUP, name, number, number.split('/')[0].lstrip('0')))
    for product, sub, market in ((CACTURNE, 'Holofoil', 0.17), (CACTURNE, 'Reverse Holofoil', 0.29),
                                 (HERACROSS, 'Normal', 0.1), (HERACROSS, 'Reverse Holofoil', 0.25)):
        conn.execute("INSERT INTO tcgplayer_price(product_id,sub_type_name,market_price,seen_at,source_updated_at) "
                     "VALUES (%s,%s,%s,now(),now())", (product, sub, market))
    rebind(conn)`,
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function signInAsOwner(page: Page) {
  await query("DELETE FROM auth_send_event");
  await fakeSignInAsOwner(page, "/collection");
  await expect(
    page.getByRole("navigation", { name: "Main views" })
  ).toBeVisible();
  await query(
    'INSERT INTO owner_binding(singleton,user_id) SELECT true,id FROM "user" WHERE email=$1 ON CONFLICT(singleton) DO UPDATE SET user_id=EXCLUDED.user_id',
    [OWNER_EMAIL]
  );
}

test.use({ viewport: { width: 1280, height: 800 } });

test("the owner reviews a set's TCGplayer finishes and one approval adds, corrects and prices its Editions", async ({
  page,
}) => {
  seedDeltaReign();
  try {
    await signInAsOwner(page);
    await page.goto(`${ORIGIN}/owner/metadata`);
    await page.getByRole("button", { name: "TCGplayer finishes" }).click();
    const queue = page.getByRole("region", { name: "TCGplayer finishes" });
    const sets = queue.getByRole("region", {
      name: "Sets with finish proposals",
    });
    await expect(sets.getByRole("row")).toHaveCount(2);
    await expect(sets).toContainText("Delta Reign");
    await expect(sets).toContainText("1 to correct · 2 to add");
    await sets.getByRole("button", { name: "Review Delta Reign" }).click();

    const card = queue.getByRole("article");
    const proposals = card.getByRole("region", {
      name: "Proposals for Delta Reign",
    });
    await expect(proposals.getByRole("row")).toHaveCount(4);
    const cacturne = proposals.getByRole("row").filter({ hasText: "Correct" });
    await expect(cacturne).toContainText("Cacturne");
    await expect(cacturne).toContainText(
      "Correct size: standard · type: normal to size: standard · type: holo (Holofoil)"
    );
    await expect(cacturne).toContainText("Cacturne 005/103 (product 727566)");
    await expect(cacturne).toContainText(
      "Holofoil $0.17 · Reverse Holofoil $0.29"
    );
    await expect(proposals).toContainText(
      "Add size: standard · type: reverse (Reverse Holofoil)"
    );
    await expectPageChecks(
      page,
      "Owner controls, TCGplayer finishes (desktop)"
    );

    // Nothing has changed before the decision.
    expect((await query("SELECT id FROM catalog_edition")).length).toBe(2);

    const approve = card.getByRole("button", { name: "Approve all 3" });
    await expect(approve).toBeDisabled();
    await card
      .getByLabel("Review reason")
      .fill("TCGplayer lists these finishes");
    await approve.click();
    await expect(sets).toHaveCount(0);
    await expect(queue).toContainText(
      "No set has a finish TCGplayer prices that no Edition takes."
    );

    // The approval's binding pass prices every Edition, the corrected one, now holo, from the Holofoil row.
    await expect
      .poll(bindings)
      .toEqual([
        "Cacturne holo Holofoil",
        "Cacturne reverse Reverse Holofoil",
        "Heracross normal Normal",
        "Heracross reverse Reverse Holofoil",
      ]);
  } finally {
    await query(
      "TRUNCATE tcgplayer_product, tcgplayer_price, price_import RESTART IDENTITY"
    );
    await query("UPDATE catalog_rule_state SET activation_id=NULL");
  }
});

async function bindings() {
  return (
    await query<{ card: string; finish: string; sub: string | null }>(
      `SELECT d.display_name AS card,e.descriptor->>'type' AS finish,b.sub_type_name AS sub
       FROM catalog_edition e JOIN catalog_printing_display d ON d.printing_id=e.printing_id
       LEFT JOIN edition_price_binding b ON b.edition_id=e.id ORDER BY 1,2`
    )
  ).map((row) => `${row.card} ${row.finish} ${row.sub}`);
}

test("a set whose proposals change after the owner opened it reloads, and the next decision goes through", async ({
  page,
}) => {
  seedDeltaReign();
  try {
    await signInAsOwner(page);
    await page.goto(`${ORIGIN}/owner/metadata`);
    await page.getByRole("button", { name: "TCGplayer finishes" }).click();
    const queue = page.getByRole("region", { name: "TCGplayer finishes" });
    const sets = queue.getByRole("region", {
      name: "Sets with finish proposals",
    });
    await sets.getByRole("button", { name: "Review Delta Reign" }).click();
    const card = queue.getByRole("article");
    const proposals = card.getByRole("region", {
      name: "Proposals for Delta Reign",
    });
    await expect(proposals.getByRole("row")).toHaveCount(4);

    // The daily price import drops Heracross's Reverse Holofoil after the owner opened the set.
    await query(
      "DELETE FROM tcgplayer_price WHERE product_id=$1 AND sub_type_name='Reverse Holofoil'",
      [727563]
    );
    await card
      .getByLabel("Review reason")
      .fill("TCGplayer lists these finishes");
    await card.getByRole("button", { name: "Approve all 3" }).click();
    await expect(card.getByRole("alert")).toHaveText(
      "These proposals changed since you opened the set. Review them again below before you decide."
    );
    await expect(proposals.getByRole("row")).toHaveCount(3);
    await expect(proposals).not.toContainText("Heracross");
    expect((await query("SELECT id FROM catalog_edition")).length).toBe(2);

    await card.getByRole("button", { name: "Approve all 2" }).click();
    await expect(sets).toHaveCount(0);
    await expect
      .poll(bindings)
      .toEqual([
        "Cacturne holo Holofoil",
        "Cacturne reverse Reverse Holofoil",
        "Heracross normal Normal",
      ]);
  } finally {
    await query(
      "TRUNCATE tcgplayer_product, tcgplayer_price, price_import RESTART IDENTITY"
    );
    await query("UPDATE catalog_rule_state SET activation_id=NULL");
  }
});
