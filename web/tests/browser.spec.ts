import { test, expect } from "@playwright/test";
import { startAsNewOwner } from "./support/owner";
import { fakeSignIn, signInAsOwner } from "./support/sign-in";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";

test("owner signs in, sees Unsorted, follows safe destination, then signs out", async ({
  page,
}) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query("DELETE FROM auth_send_event");
  await startAsNewOwner(pool);
  await fakeSignIn(page, { next: "/locations" });
  await expect(page).toHaveURL(
    `${process.env.TEST_ORIGIN || "http://localhost:5173"}/collection`
  );
  await expect(page.getByRole("heading", { name: "All Owned" })).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Locations" })
      .getByRole("link", { name: "Unsorted", exact: true })
      .first()
  ).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "All Owned" })).toBeVisible();
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Sign Out" }).click();
  await expect(
    page.getByRole("link", { name: "Continue with Google" })
  ).toBeVisible();
  await expect(page).toHaveURL(
    `${process.env.TEST_ORIGIN || "http://localhost:5173"}/collection`
  );
  await pool.end();
});

test("external return destinations are discarded", async ({ page }) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query("DELETE FROM auth_send_event");
  await fakeSignIn(page, { next: "https://example.com/steal" });
  // A provider sign-in with no safe destination lands on /collection (spec), not on the email flow's /workspace.
  await expect(page).toHaveURL(
    `${process.env.TEST_ORIGIN || "http://localhost:5173"}/collection`
  );
  await pool.end();
});

test("bound owner starts one catalog run from the private panel", async ({
  page,
}) => {
  const gate = process.env.CATALOG_PROCESS_FIXTURE_DIR;
  if (!gate)
    throw new Error(
      "Configure the CI deterministic catalog child source before this test"
    );
  mkdirSync(gate, { recursive: true });
  rmSync(`${gate}/release`, { force: true });
  execFileSync(
    ".venv/bin/python",
    ["-c", "from test_catalog import reset_catalog; reset_catalog()"],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query("DELETE FROM auth_send_event");
  await pool.query("DELETE FROM owner_binding");
  await pool.query(
    "UPDATE catalog_run SET phase='failed',outcome='failed',finished_at=now() WHERE outcome IS NULL"
  );
  const email = process.env.OWNER_EMAIL || "owner@example.test";
  await signInAsOwner(page, "/collection");
  await expect(page.getByRole("heading", { name: "All Owned" })).toBeVisible();
  await page.getByRole("button", { name: "Account" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Owner Controls" })
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  const result = await pool.query('SELECT id FROM "user" WHERE email=$1', [
    email,
  ]);
  await pool.query(
    "INSERT INTO owner_binding(singleton,user_id) VALUES(true,$1)",
    [result.rows[0].id]
  );
  await page.reload();
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Owner Controls" }).click();
  await expect(
    page.getByRole("heading", { name: "English Catalog Pull" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Start Full Pull" }).click();
  await expect(page.getByText(/Phase: (queued|enumerating)/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start Full Pull" })
  ).toBeDisabled();
  expect(
    (
      await pool.query(
        "SELECT count(*) AS n FROM catalog_run WHERE outcome IS NULL"
      )
    ).rows[0].n
  ).toBe("1");
  await page.goto("about:blank");
  writeFileSync(`${gate}/release`, "released");
  await expect
    .poll(
      async () =>
        (
          await pool.query(
            "SELECT outcome FROM catalog_run ORDER BY started_at DESC LIMIT 1"
          )
        ).rows[0]?.outcome
    )
    .toBe("succeeded");
  await page.goto(
    `${process.env.TEST_ORIGIN || "http://localhost:5173"}/locations`
  );
  await expect(page).toHaveURL(/\/collection(\?|$)/);
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Owner Controls" }).click();
  await expect(page.getByText("Phase: complete")).toBeVisible();
  await pool.end();
});
