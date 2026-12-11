// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const toast = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("../../../ui/Toast", () => ({ useToast: () => toast }));
import { EditionProposals } from "./EditionProposals";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function () {};

const proposal = (offered: string[]) => ({
  key: "p:1:Holofoil",
  kind: "correct_finish",
  printing_id: "p",
  edition_id: "e",
  name: "Cacturne",
  set_id: "me06",
  collector_number: "005",
  descriptor: { type: "holo", size: "standard" },
  sibling_descriptor: { type: "normal", size: "standard" },
  product_id: 1,
  product_name: "Cacturne",
  product_number: "005/103",
  group_id: 1,
  sub_type_name: "Holofoil",
  offered: offered.map((sub_type_name) => ({
    sub_type_name,
    market_price: "0.17",
  })),
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("after the proposals change under the owner, the set reloads, says so, and the next decision uses what is shown", async () => {
  // TCGplayer adds a Normal subtype after the owner opened the set: the server's digest moves from "a" to "b".
  let digest = "a".repeat(64);
  let offered = ["Holofoil", "Reverse Holofoil"];
  const sent: string[] = [];
  let setReads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status });
      if (path.endsWith("/api/admin/edition-proposals"))
        return json(200, [
          {
            set_id: "me06",
            set_name: "Delta Reign",
            corrections: 1,
            additions: 0,
          },
        ]);
      if (path.endsWith("/sets/me06")) {
        setReads++;
        return json(200, {
          set_id: "me06",
          set_name: "Delta Reign",
          proposals: [proposal(offered)],
          evidence_digest: digest,
        });
      }
      const body = JSON.parse(String(init?.body));
      sent.push(body.evidence_digest[0]);
      return body.evidence_digest === digest
        ? json(200, {
            decision: "approve",
            corrected: 1,
            added: 0,
            rejected: 0,
            created_edition_ids: [],
          })
        : json(409, { detail: { code: "PROPOSALS_CHANGED" } });
    })
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const flush = async () => {
    for (let i = 0; i < 5; i++)
      await act(async () => {
        await Promise.resolve();
      });
  };
  await act(async () =>
    root.render(h(EditionProposals, { onChanged: () => {} }))
  );
  await flush();
  (
    host.querySelector('[aria-label="Review Delta Reign"]') as HTMLButtonElement
  ).click();
  await flush();
  expect(setReads).toBe(1);

  digest = "b".repeat(64);
  offered = ["Normal", "Holofoil", "Reverse Holofoil"];
  const reason = host.querySelector("textarea") as HTMLTextAreaElement;
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )!.set!;
  await act(async () => {
    setValue.call(reason, "Checked");
    reason.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const approve = () =>
    [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Approve all")
    )!;

  await act(async () => approve().click());
  await flush();
  expect(sent).toEqual(["a"]);
  expect(setReads).toBe(2);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "These proposals changed since you opened the set. Review them again below before you decide."
  );
  expect(host.textContent).toContain("Normal $0.17");
  expect(toast.show).not.toHaveBeenCalled();

  await act(async () => approve().click());
  await flush();
  expect(sent).toEqual(["a", "b"]);
  expect(toast.show).toHaveBeenCalledWith({
    message:
      "Delta Reign: 1 corrected and 0 added. Prices follow the next binding pass.",
  });
  await act(async () => root.unmount());
});
