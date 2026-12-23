import type { PillTone } from "./Pill";

/** A Format check's result and its words, shared by both games. Each game names its own Formats and reads its own check. */

/** A legality Pill's words: the Format, then its standing. */
export const STANDING_WORDS = {
  legal: "Legal",
  not_legal: "Not legal",
  unknown: "Unknown",
} as const;

export type Standing = keyof typeof STANDING_WORDS;

/** The Pill tone that repeats a standing. */
export const STANDING_TONES: Record<Standing, PillTone> = {
  legal: "ok",
  not_legal: "bad",
  unknown: "unverified",
};

export type FormatIssue = {
  code: string;
  reason: string;
  kind: "deck" | "card";
  effect: "not_legal" | "unknown";
  /** The Deck List lines (Edition ids) it concerns. */
  lines: string[];
  /** Puts `reasons`, or without them the names of the issue's cards, behind a button that reads `label`. */
  more?: { label: string; reasons?: string[] };
};

export type FormatResult = {
  status: Standing;
  issues: FormatIssue[];
  /** The day it was checked for (YYYY-MM-DD). */
  evaluated_on: string;
  notes: string[];
};

const STATUS: Record<Standing, { mark: string; text: string; tone: PillTone }> =
  {
    legal: {
      mark: "✓",
      text: STANDING_WORDS.legal,
      tone: STANDING_TONES.legal,
    },
    not_legal: {
      mark: "✕",
      text: STANDING_WORDS.not_legal,
      tone: STANDING_TONES.not_legal,
    },
    unknown: {
      mark: "?",
      text: STANDING_WORDS.unknown,
      tone: STANDING_TONES.unknown,
    },
  };

/** "✓" and "Legal", "✕" and "Not legal", or "?" and "Unknown", with the Pill tone that repeats it. */
export function statusOf(status: Standing) {
  return STATUS[status];
}

/** "1 issue", "3 issues". */
export function issueCount(result: Pick<FormatResult, "issues">): string {
  const count = result.issues.length;
  return `${count} ${count === 1 ? "issue" : "issues"}`;
}

/**
 * The Deck List lines (Edition ids) that a card-level issue names. Deck-level issues also list lines (a deck
 * with no Basic Pokémon lists every line), but they are about the deck, so they highlight nothing.
 */
export function flaggedLines(result: FormatResult | null): Set<string> {
  const lines = new Set<string>();
  for (const issue of result?.issues ?? [])
    if (issue.kind === "card") for (const line of issue.lines) lines.add(line);
  return lines;
}

export function deckIssues(result: FormatResult): FormatIssue[] {
  return result.issues.filter((issue) => issue.kind === "deck");
}

export function cardIssues(result: FormatResult): FormatIssue[] {
  return result.issues.filter((issue) => issue.kind === "card");
}

/** "Oct 14, 2026" for an ISO date (YYYY-MM-DD), read as that calendar day wherever the browser is. */
export function dayText(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
