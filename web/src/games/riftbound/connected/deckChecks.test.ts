import { afterEach, expect, it, vi } from "vitest";
import { connectedChecks } from "./deckChecks";

const DECK = "00000000-0000-4000-8000-00000000000d";
afterEach(() => vi.unstubAllGlobals());

function answering(status: number, body: unknown) {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (path: string) => {
    paths.push(path);
    return new Response(JSON.stringify(body), { status });
  });
  return paths;
}
const signal = () => new AbortController().signal;

it("reads a Deck's check for today or another date, with its unknown cards said together", async () => {
  const paths = answering(200, {
    deck_list_revision: 7,
    format: "standard",
    status: "unknown",
    issues: [
      {
        code: "card_unknown",
        reason: "We can't check this card yet",
        kind: "card",
        effect: "unknown",
        lines: ["a", "b"],
      },
    ],
    evaluated_on: "2026-12-22",
    notes: ["3 cards over 40 count as your sideboard"],
    disclaimer: "This is a guide, not a ruling.",
  });
  const checks = connectedChecks("owner");
  expect(await checks.check(DECK, undefined, signal())).toEqual({
    listRevision: 7,
    result: {
      status: "unknown",
      issues: [
        {
          code: "card_unknown",
          reason: "We can't check 2 cards yet",
          kind: "card",
          effect: "unknown",
          lines: ["a", "b"],
        },
      ],
      evaluated_on: "2026-12-22",
      notes: ["3 cards over 40 count as your sideboard"],
    },
    disclaimer: "This is a guide, not a ruling.",
  });
  await checks.check(DECK, "2027-01-29", signal());
  expect(paths).toEqual([
    `/api/riftbound/decks/${DECK}/format-checks`,
    `/api/riftbound/decks/${DECK}/format-checks?as_of=2027-01-29`,
  ]);
});

it("fails when the API refuses", async () => {
  answering(404, { detail: { code: "DECK_NOT_FOUND" } });
  await expect(
    connectedChecks("owner").check(DECK, undefined, signal())
  ).rejects.toThrow();
});
