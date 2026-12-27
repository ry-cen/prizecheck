// @vitest-environment jsdom
// Every Pokémon screen that shows a report's or a review's evidence makes it a link only when it is http(s).
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ToastProvider } from "../../ui/Toast";
import { CatalogCardPopup } from "./catalog/CatalogCardPopup";
import { Correction } from "./EditionCorrections";
import { safeLink } from "./evidenceLink";
import { MetadataReview } from "./MetadataReview";
import { MissingQueue } from "./owner/MissingQueue";

let evidence: string;
vi.mock("../../ui/CardPopup", () => ({
  CardPopup: ({ children }: { children: ReactNode }) =>
    h("div", null, children),
  CardArt: () => null,
}));
vi.mock("./EditionPrice", () => ({ EditionPrice: () => null }));
vi.mock("./catalog/useCardDetails", () => ({
  useCardDetails: () => ({
    reload: vi.fn(),
    details: {
      state: "ready",
      browse: "ok",
      rows: [],
      printing: {
        id: "p",
        name: "Switch",
        identity_name: "Switch",
        source: "manual",
        evidence_url: evidence,
        editions: [],
      },
      editions: [
        {
          id: "e",
          active: true,
          reviewed: true,
          evidenceUrl: evidence,
          descriptor: { finish: "normal" },
          owned: 0,
        },
        // The selected Edition's own notes show only beside another Edition.
        {
          id: "f",
          active: true,
          descriptor: { finish: "reverse_holo" },
          owned: 0,
        },
      ],
    },
  }),
  useCopiesWhere: () => ({ state: "ready", holdings: [] }),
}));
vi.mock("./catalog/usePlaces", () => ({
  usePlaces: () => ({ state: "ready", leaves: [] }),
}));
vi.mock("./social/FriendsWhoHaveThis", () => ({
  FriendsWhoHaveThis: () => null,
}));
vi.mock("./trades/AskToTrade", () => ({ AskToTrade: () => null }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const report = {
        id: "report-1",
        kind: "printing",
        status: "pending",
        english_name: "Switch",
        evidence_url: evidence,
        note: "",
        created_at: "2026-12-26T00:00:00Z",
      };
      const target = {
        kind: "edition",
        target: "marketplace",
        printing_id: "p",
        edition_id: "e",
        name: "Switch",
        state: "quarantined",
        source_candidate: {},
        report_ids: [],
        reports: [],
        rejected_fingerprints: [],
      };
      const decision = {
        id: "decision-1",
        decision: "correct",
        checks: {},
        evidence_url: evidence,
        reason: "Checked",
        reviewer_id: "owner",
        reviewed_at: "2026-12-26T00:00:00Z",
      };
      return new Response(
        JSON.stringify(
          path.includes("missing-card-reports")
            ? [report]
            : path.endsWith("/history")
              ? [decision]
              : { items: [target], next_cursor: null }
        )
      );
    })
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const press = async (name: string) => {
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((b) =>
        (b.getAttribute("aria-label") ?? b.textContent)!.startsWith(name)
      )!
      .click()
  );
  await settle();
};
const noop = () => {};
const screens = {
  "the missing-card queue": async () => {
    await show(h(MissingQueue, { onChanged: noop }));
    await press("Review");
    return "Missing Printing";
  },
  "the decision history": async () => {
    await show(h(MetadataReview, { onChanged: noop }));
    await press("Review");
    await press("Show History");
    return "Reason: Checked";
  },
  "an Edition correction": async () => {
    await show(
      h(Correction, {
        holding: { printing_name: "Switch", quantity: "1" } as never,
        correction: { evidence_url: evidence, reason: "Wrong finish" } as never,
        onChanged: async () => {},
      })
    );
    return "Wrong finish";
  },
  "the card popup": async () => {
    await show(
      h(CatalogCardPopup, {
        request: { printingId: "p", editionId: "e", row: null, report: null },
        onClose: noop,
        position: null,
        canPrevious: false,
        canNext: false,
        onPrevious: noop,
        onNext: noop,
        pendingFor: () => ({ current: null }),
        location: null,
        onLocation: noop,
        alsoOffer: null,
        onAdded: async () => null,
      })
    );
    return "Owner reviewed manual Edition";
  },
};
const show = async (screen: ReactNode) => {
  await act(async () => root.render(h(ToastProvider, null, screen)));
  await settle();
};
const links = () =>
  [...host.querySelectorAll('a[target="_blank"]')].map((a) =>
    a.getAttribute("href")
  );

test.each(Object.entries(screens))(
  "%s links to evidence on the web, and shows no link for any other address",
  async (name, open) => {
    // The popup shows the Printing's evidence and the selected Edition's.
    const count = name === "the card popup" ? 2 : 1;
    evidence = "https://example.org/photo?a=1&b=2";
    await open();
    expect(links()).toEqual(Array(count).fill(evidence));
    await act(async () => root.render(null));
    evidence = "notes:photo-1";
    const shown = await open();
    expect(host.textContent).toContain(shown);
    expect(links()).toEqual([]);
  }
);

test("only an http(s) address is a link, unchanged", () => {
  for (const url of ["http://example.org/", "HTTPS://example.org/a b"])
    expect(safeLink(url)).toBe(url);
  for (const url of [null, undefined, "", "/photo", "notes:x", "//example.org"])
    expect(safeLink(url)).toBeUndefined();
});
