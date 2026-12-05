// @vitest-environment jsdom
// Card reports reads each kind of report on its own, again on every show, the first one after the shell's
// background read too, and never cancels a read still running but reads that kind again after it (#774).
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReportView } from "../generated";
import type { MetadataReportView } from "../metadata_generated";

const api = vi.hoisted(() => ({
  missing: vi.fn<() => Promise<ReportView[]>>(),
  details: vi.fn<() => Promise<MetadataReportView[]>>(),
}));
vi.mock("../generated", () => ({
  getMyMissingCardReports: api.missing,
  respondToMissingCardReview: vi.fn(),
  submitMissingCardReport: vi.fn(),
}));
vi.mock("../metadata_generated", () => ({
  getMyMetadataReports: api.details,
  answerMetadataReport: vi.fn(),
}));
import { MissingCardsPage } from "./MissingCardsPage";

const missingRow: ReportView = {
  id: "m1",
  kind: "printing",
  status: "pending",
  set_id: "jungle",
  set_name: "Jungle",
  collector_number: "60",
  english_name: "Pikachu",
  printing_id: null,
  descriptor: null,
  evidence_url: null,
  note: "",
  review_reason: null,
  approved_printing_id: null,
  approved_edition_id: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};
const detailRow: MetadataReportView = {
  id: "d1",
  target: "marketplace",
  issue: "incorrect",
  printing_id: "p1",
  edition_id: "e1",
  proposed: { product_id: "4321" },
  evidence_url: null,
  note: "",
  status: "pending",
  review_reason: null,
  observed_revision: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.resetAllMocks();
});

async function show(active: boolean) {
  await act(async () => {
    root.render(createElement(MissingCardsPage, { active, message: "" }));
  });
}
/** Lets settled reads reach the page. */
const settle = () => act(async () => {});
const table = (name: string) =>
  host.querySelector(`[role="region"][aria-label="${name}"]`);
const retry = (name: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="Retry ${name}"]`);

it("shows on its first visit a card-detail report sent after the background read", async () => {
  api.missing.mockResolvedValue([]);
  api.details.mockResolvedValueOnce([]).mockResolvedValue([detailRow]);
  await show(false);
  await settle();
  expect(host.textContent).toContain("No reports yet.");

  await show(true);
  await settle();
  expect(api.details).toHaveBeenCalledTimes(2);
  expect(table("Card details")?.textContent).toContain("Price match");
});

it("keeps a background read still running at the first visit, then reads again and shows a report sent meanwhile", async () => {
  const warm = deferred<MetadataReportView[]>();
  api.missing.mockResolvedValue([]);
  api.details.mockReturnValueOnce(warm.promise).mockResolvedValue([detailRow]);
  await show(false);
  await show(true);
  await settle();
  expect(api.details).toHaveBeenCalledTimes(1);

  await act(async () => warm.resolve([]));
  await settle();
  expect(api.details).toHaveBeenCalledTimes(2);
  expect(table("Card details")?.textContent).toContain("Price match");
});

it("offers Retry when a background read and the read after it both fail", async () => {
  const warm = deferred<ReportView[]>();
  api.missing
    .mockReturnValueOnce(warm.promise)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue([missingRow]);
  api.details.mockResolvedValue([]);
  await show(false);
  await show(true);
  await settle();
  expect(api.missing).toHaveBeenCalledTimes(1);

  await act(async () => warm.reject(new Error("offline")));
  await settle();
  expect(api.missing).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain("Loading");
  expect(host.textContent).toContain("These reports couldn't be loaded.");

  await act(async () => retry("Missing cards")!.click());
  await settle();
  expect(retry("Missing cards")).toBeNull();
  expect(table("Missing cards")?.textContent).toContain("Pikachu");
});

it("shows one kind when the other kind's read fails, with Retry for the failed one", async () => {
  api.missing.mockResolvedValue([missingRow]);
  api.details
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue([detailRow]);
  await show(true);
  await settle();
  expect(table("Missing cards")?.textContent).toContain("Pikachu");
  expect(table("Card details")).toBeNull();
  expect(retry("Missing cards")).toBeNull();

  await act(async () => retry("Card details")!.click());
  await settle();
  expect(retry("Card details")).toBeNull();
  expect(table("Card details")?.textContent).toContain("Price match");
});

it("keeps the reports on screen when a later read fails", async () => {
  api.missing.mockResolvedValue([missingRow]);
  api.details
    .mockResolvedValueOnce([detailRow])
    .mockRejectedValue(new Error("offline"));
  await show(true);
  await settle();
  await show(false);
  await show(true);
  await settle();
  expect(api.details).toHaveBeenCalledTimes(2);
  expect(table("Card details")?.textContent).toContain("Price match");
  expect(host.textContent).not.toContain("couldn't be loaded");
});
