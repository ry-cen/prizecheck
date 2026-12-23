import type { FormatIssue, FormatResult } from "../../ui/formatResult";

/** A Deck List checked against Standard. It is advice: no edit waits for it or is refused because of it. */
export type DeckCheck = {
  /** The Deck List revision it is about. */
  listRevision: number;
  /** Its issues are grouped (`groupUnknown`), so a count, a list and a mark all agree. */
  result: FormatResult;
  disclaimer: string;
};

export interface DeckChecks {
  readonly owner: string;
  /** Checks the Deck List as it is now, for `asOf` (YYYY-MM-DD) or today. */
  check(
    deckId: string,
    asOf: string | undefined,
    signal: AbortSignal
  ): Promise<DeckCheck>;
}

/** More cards than this are named only once asked for. */
const NAMED_CARDS = 3;

/** What several cards with the same gap are called together. Two finishes of one card are two Deck List lines, so two. */
const CARD_GAPS: Partial<Record<string, (cards: number) => string>> = {
  card_unknown: (cards) => `We can't check ${cards} cards yet`,
  set_legality_unknown: (cards) =>
    `We don't know yet whether ${cards} cards are legal in Standard`,
};

/** One gap, from every unknown issue with one `code`. */
function gap(issues: readonly FormatIssue[]): FormatIssue {
  const [first] = issues;
  const lines = [...new Set(issues.flatMap((issue) => issue.lines))];
  const together = CARD_GAPS[first.code];
  if (together && lines.length > 1)
    return {
      ...first,
      reason: together(lines.length),
      lines,
      ...(lines.length > NAMED_CARDS
        ? { more: { label: `Show ${lines.length} Cards` } }
        : {}),
    };
  if (first.code === "count_unknown" && issues.length > 1)
    return {
      ...first,
      reason:
        "We can't count every part of this deck yet, because we can't check every card",
      lines,
      more: {
        label: "Show What We Can't Count",
        reasons: issues.map((issue) => issue.reason),
      },
    };
  return first;
}

/**
 * Says each kind of gap in a result once (owner decision 2026-12-22): a Deck List full of cards we can't check would
 * otherwise read as a long list of problems. Broken rules, and gaps of any other kind, are left as they are. A grouped
 * gap takes the place of its first member.
 */
export function groupUnknown(issues: readonly FormatIssue[]): FormatIssue[] {
  const gaps = new Map<string, FormatIssue[]>();
  const grouped = (issue: FormatIssue) =>
    issue.effect === "unknown" &&
    (issue.code === "count_unknown" || issue.code in CARD_GAPS);
  for (const issue of issues)
    if (grouped(issue))
      gaps.set(issue.code, [...(gaps.get(issue.code) ?? []), issue]);
  return issues.flatMap((issue) => {
    if (!grouped(issue)) return issue;
    const members = gaps.get(issue.code)!;
    return issue === members[0] ? gap(members) : [];
  });
}
