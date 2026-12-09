import {
  SocialError,
  type InboxUpdate,
  type LoanView,
} from "../../../social_generated";
import { SUSPENDED_NOTE } from "../trades/conversationMessages";
import { variantLabel } from "../../../ui/variantLabel";

/** The Loans tab (social network #252): /loans, and one Loan at /loans/<id>. */
export const LOANS_PATH = "/loans";

export function loanPath(id: string): string {
  return `${LOANS_PATH}/${encodeURIComponent(id)}`;
}

/** "1 card", "3 cards". */
export function cardCount(n: number): string {
  return n === 1 ? "1 card" : `${n} cards`;
}

/** "1 copy", "2 copies": a quantity that says what it counts. */
export function copiesLabel(n: number): string {
  return n === 1 ? "1 copy" : `${n} copies`;
}

/**
 * Where a borrower's copies go until they arrive, and where they arrived: with a Deck the lead before its name ("For
 * Charizard", "Arrived in Charizard"), without one the whole phrase ("Goes to Unsorted", "Arrived in Unsorted").
 * The copies arrive when the borrower confirms their own handover, which can come before the lender's, so this reads
 * the borrower's confirmation (the reader's own on the borrower's side, the other collector's on the lender's) and not
 * the Loan's state; taking the confirmation back returns the "goes" wording. Past tense after arrival, because the
 * borrower may Move the copies later and the Loan doesn't follow them.
 */
export function borrowedPlace(
  loan: Pick<
    LoanView,
    "state" | "role" | "you_confirmed_handover" | "they_confirmed_handover"
  >
): { deck: string; unsorted: string } {
  const borrowerConfirmed =
    loan.role === "borrower"
      ? loan.you_confirmed_handover
      : loan.they_confirmed_handover;
  return loan.state === "handed_over" || borrowerConfirmed
    ? { deck: "Arrived in", unsorted: "Arrived in Unsorted" }
    : { deck: "For", unsorted: "Goes to Unsorted" };
}

/** Whether the lender promised anything yet: a Loan they accepted, before or after it closed. */
function promisedAny(loan: LoanView): boolean {
  return loan.lines.some((line) => line.promised !== "0");
}

/** The copies a Loan is about: what was promised once the lender accepted, before that what was asked. */
export function loanCopies(loan: LoanView): number {
  const promised = promisedAny(loan);
  return loan.lines.reduce(
    (total, line) => total + Number(promised ? line.promised : line.requested),
    0
  );
}

/** The lines a Loan is about: the promised ones once accepted (a line left out drops away), else every line. */
export function loanLines(loan: LoanView): LoanView["lines"] {
  return promisedAny(loan)
    ? loan.lines.filter((line) => line.promised !== "0")
    : loan.lines;
}

/** The reader's role, omitting Loans closed before the cards were handed over. */
export function loanRoleFact(
  loan: Pick<LoanView, "state" | "role" | "closed_reason">
): string | null {
  if (loan.state !== "closed")
    return loan.role === "lender" ? "You're lending" : "You're borrowing";
  if (loan.closed_reason === "returned" || loan.closed_reason === "written_off")
    return loan.role === "lender" ? "You lent" : "You borrowed";
  return null;
}

/**
 * The plain-language headline from the reader's side (Loans verdict, variant E): "Ash K. wants to borrow 3 cards",
 * "You asked Misty W. for 3 cards", "You're lending Ash K. 2 cards". It names no Location, Deck or reason: a cancel
 * reads "Ash K. cancelled this Loan" whatever lay behind it.
 */
export function loanHeadline(loan: LoanView): string {
  const other = loan.other.display_name;
  const cards = cardCount(loanCopies(loan));
  const lender = loan.role === "lender";
  const by = loan.closed_by;
  switch (loan.state) {
    case "requested":
      return lender
        ? `${other} wants to borrow ${cards}`
        : `You asked ${other} for ${cards}`;
    case "offered":
      return lender
        ? `You offered ${other} ${cards}`
        : `${other} offered to lend you ${cards}`;
    case "accepted":
      if (loan.they_confirmed_handover && !loan.you_confirmed_handover)
        return lender
          ? `${other} says they have your ${cards}`
          : `${other} says they handed you ${cards}`;
      return lender
        ? `You're lending ${other} ${cards}`
        : `${other} is lending you ${cards}`;
    case "handed_over": {
      // Written-off copies the borrower still has to answer for (#257).
      const awaiting = Number(loan.awaiting_choice ?? "0");
      if (!lender && awaiting > 0)
        return `${other} wrote off ${cardCount(awaiting)} you have`;
      const copies = loanLines(loan).reduce(
        (sum, line) => sum + lineOut(line),
        0
      );
      // Describe the pending claim without treating it as a completed inventory return.
      const pending = loan.pending_return;
      if (pending && pending.you_confirmed !== pending.they_confirmed) {
        const returning = pending.lines.reduce(
          (sum, line) => sum + Number(line.copies),
          0
        );
        const back = cardCount(returning);
        const claim = pending.you_confirmed
          ? lender
            ? `You recorded ${back} back`
            : `You recorded giving back ${back}`
          : lender
            ? `${other} says they gave back ${back}`
            : `${other} says they got ${back} back`;
        const next = pending.you_confirmed
          ? loan.other.collector_id === null
            ? "Finish the return"
            : `Waiting for ${other} to confirm`
          : "Waiting for you to confirm";
        const remaining = Math.max(0, copies - returning);
        return `${claim} · ${next}${remaining > 0 ? ` · ${cardCount(remaining)} still out` : ""}`;
      }
      // Everything written off while the borrower still answers for it (#257).
      if (copies === 0)
        return lender
          ? `${other} has no cards of yours`
          : `You have no cards of ${other}'s`;
      const out = cardCount(copies);
      return lender
        ? `${other} has ${out} of yours`
        : `You have ${out} of ${other}'s`;
    }
    case "closed":
      if (loan.closed_reason === "declined")
        return by === "you"
          ? `You declined ${other}'s request for ${cards}`
          : `${other} declined your request for ${cards}`;
      // A Lend Offer's lender withdraws it, as a Borrow Request's borrower does (owner's decision, 2026-10-16).
      if (loan.closed_reason === "withdrawn" && loan.kind === "lend_offer")
        return by === "you"
          ? `You withdrew your offer to ${other}`
          : `${other} withdrew their offer to lend you ${cards}`;
      if (loan.closed_reason === "withdrawn")
        return by === "you"
          ? `You withdrew your request to ${other}`
          : `${other} withdrew their request for ${cards}`;
      if (loan.closed_reason === "cancelled")
        return by === "you"
          ? "You cancelled this Loan"
          : `${other} cancelled this Loan`;
      return lender
        ? `Your Loan to ${other} ended`
        : `Your Loan from ${other} ended`;
  }
}

/**
 * A line's copies still out (#255): promised, less those written off (#257) and those back in complete returns. With no
 * return pending, both sides have this many out.
 */
export function lineOut(line: {
  promised: string;
  written_off: string;
  returned?: string;
}): number {
  return Math.max(
    0,
    Number(line.promised) -
      Number(line.written_off) -
      Number(line.returned ?? "0")
  );
}

/** The card names under a row's headline: "Iono, Boss's Orders and 2 more". */
export function loanCardNames(loan: LoanView): string {
  const names = [...new Set(loanLines(loan).map((line) => line.name))];
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

const DATE = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "Jan 31, 2099" for a return-by date ("2099-01-31"), read as a calendar day wherever the reader is. */
export function dayText(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return DATE.format(new Date(year, month - 1, date));
}

/** The calendar day after `day` ("2099-01-31" gives "2099-02-01"). */
export function dayAfter(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(year, month - 1, date + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
}

/** Today as the date input's value (local calendar day). */
export function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The line under a row's card names: "Waiting for Misty W. to answer", "Waiting for Ash K. to confirm", or the
 * return-by date. Null when there is nothing to say.
 */
export function loanStatus(loan: LoanView): string | null {
  const waiting = waitingText(loan);
  if (waiting) return waiting;
  // More time the borrower asked for, which the lender answers (#256).
  if (loan.role === "lender" && loan.extension_to)
    return `${loan.other.display_name} asked for more time`;
  if (loan.overdue_since) return `Overdue since ${dayText(loan.overdue_since)}`;
  if (loan.state !== "closed" && loan.return_by)
    return `Due back ${dayText(loan.return_by)}`;
  return null;
}

/**
 * "Waiting for Misty W. to answer", or "… to confirm" a handover or a return (#255) the reader confirmed, while the
 * other side is next; else null.
 */
export function waitingText(loan: LoanView): string | null {
  const other = loan.other.display_name;
  if (loan.state === "requested" && loan.role === "borrower")
    return `Waiting for ${other} to answer`;
  // A Lend Offer the borrower hasn't answered (#258).
  if (loan.state === "offered" && loan.role === "lender")
    return `Waiting for ${other} to answer`;
  if (
    loan.state === "accepted" &&
    loan.you_confirmed_handover &&
    !loan.they_confirmed_handover
  )
    return `Waiting for ${other} to confirm`;
  const pending = loan.pending_return;
  if (
    loan.state !== "closed" &&
    pending &&
    pending.you_confirmed &&
    !pending.they_confirmed &&
    loan.other.collector_id !== null
  )
    return `Waiting for ${other} to confirm`;
  return null;
}

/**
 * The step a Loan waits on the reader for, as the inbox's line names it after the other collector (#259): "Kim · Hand
 * over". Null when it waits on nothing.
 */
export function waitingLabel(loan: LoanView): string | null {
  switch (loan.waiting) {
    case "answer":
      return "Answer";
    case "fix_picks":
      return "Update picks";
    case "choose_written_off":
      return "Keep or remove";
    case "confirm_return":
      return "Confirm return";
    case "hand_over":
      return "Hand over";
    case "confirm_handover":
      return "Confirm you have them";
    case "answer_more_time":
      return "Asked for more time";
    default:
      return null;
  }
}

/**
 * An update under the inbox's Earlier (#259), from the reader's side: "Kim accepted your request", "Kim cancelled this
 * Loan", "Kim withdrew their offer". It never says why: a Loan cancelled by an unfriend or a Block reads like any other
 * cancel.
 */
export function updateText(update: InboxUpdate): string {
  const other = update.other_name;
  const what = update.loan_kind === "lend_offer" ? "offer" : "request";
  switch (update.kind) {
    case "accepted":
      return `${other} accepted your ${what}`;
    case "partly_accepted":
      return `${other} accepted part of your ${what}`;
    case "declined":
      return `${other} declined your ${what}`;
    case "cancelled":
      return `${other} cancelled this Loan`;
    case "withdrawn":
      return `${other} withdrew their ${what}`;
    case "return_by_changed":
      return `${other} changed the return-by date`;
    case "overdue":
      return update.role === "lender"
        ? `Your Loan to ${other} is overdue`
        : `Your Loan from ${other} is overdue`;
    case "nudge_answer":
      if (update.loan_kind === "lend_offer")
        return update.role === "lender"
          ? `${other} hasn't answered your offer yet`
          : `${other}'s offer is still waiting for your answer`;
      return update.role === "lender"
        ? `${other}'s request is still waiting for your answer`
        : `${other} hasn't answered your request yet`;
    case "nudge_handover":
      return `Your Loan with ${other} hasn't been handed over yet`;
  }
}

/**
 * How many of the collector's Loans with this collector Remove Friend or Block would cancel (#260): the Borrow
 * Requests, Lend Offers and accepted Loans, either way round, that nobody has confirmed a handover for. The same rule
 * as the API's `end_loans_between`, over the Loans tab's read, which lists every open Loan. The question's wording,
 * with the Trades it cancels too, is `games/pokemon/social/friendshipEnding`'s (Trading #274).
 */
export function loansEnding(
  loans: readonly LoanView[],
  collectorId: string
): number {
  return loans.filter(
    (loan) =>
      loan.other.collector_id === collectorId &&
      (loan.state === "requested" ||
        loan.state === "offered" ||
        loan.state === "accepted") &&
      !loan.you_confirmed_handover &&
      !loan.they_confirmed_handover
  ).length;
}

/** "PAL 185 · Reverse Holo": a Loan line's or draft line's Edition, as the Want List writes it. */
export function lineEdition(line: {
  set_code: string;
  collector_number: string;
  descriptor: Record<string, unknown>;
}): string {
  return `${line.set_code} ${line.collector_number} · ${variantLabel(line.descriptor)}`;
}

function minutes(cause: SocialError): string {
  const n = Number(cause.detail.retry_after_minutes) || 60;
  return `${n} ${n === 1 ? "minute" : "minutes"}`;
}

/** Whether a failed step's outcome is unknown (no answer, or a server error): retry it with the same key. */
export function outcomeUnknown(cause: unknown): boolean {
  return !(cause instanceof SocialError) || cause.status >= 500;
}

/**
 * What a Loan step that failed says. `card` names a line's card by its Edition id, for the refusals that say which.
 */
export function loanStepMessage(
  cause: unknown,
  other: string,
  card: (editionId: string) => string
): string {
  if (outcomeUnknown(cause))
    return "The Loan may not have been updated. Check your connection and try again.";
  const error = cause as SocialError;
  switch (error.code) {
    case "OFFER_CHANGED":
      return "The Loan terms changed. Review the current terms before trying again.";
    case "LOAN_CHANGED":
    case "STEP_NOT_ALLOWED":
      return "This Loan has changed. Check it and try again.";
    case "LOAN_NOT_FOUND":
      return "This Loan can't be found.";
    case "NOT_FRIENDS":
      return `${other} isn't one of your Friends anymore.`;
    case "NOT_ENOUGH_COPIES": {
      const available = String(error.detail.available ?? "0");
      return `You have only ${available} of ${card(String(error.detail.edition_id ?? ""))} to lend now.`;
    }
    case "NOTHING_PROMISED":
      return "Lend at least one card, or decline the request.";
    case "PICKS_OUT_OF_DATE":
      return "A pick is out of date. Use the suggested picks first.";
    case "PICKS_UP_TO_DATE":
      return "Your picks are already up to date.";
    case "MORE_THAN_OUT": {
      const out = String(error.detail.out ?? "0");
      return `Only ${out} of ${card(String(error.detail.edition_id ?? ""))} ${out === "1" ? "is" : "are"} out now.`;
    }
    case "NOTHING_RETURNED":
      return "Return at least one card.";
    case "NOTHING_WRITTEN_OFF":
      return "Write off at least one card.";
    case "CHOICE_CHANGED":
      return "This Loan has changed. Check it and try again.";
    case "UNSORTED_UNAVAILABLE":
      return "Your top-level Unsorted can't hold cards. Make it a Storage Leaf in Collection, then try again.";
    case "MORE_THAN_OFFERED":
      return "Take at most the copies offered.";
    case "DECK_NOT_FOUND":
      return "That Deck is gone. Choose another, or Unsorted.";
    case "INVALID_RETURN_BY":
      return "Choose a return-by date from today on.";
    case "RETURN_BY_EARLIER":
      return "Once the cards are handed over, the return-by date can only move later.";
    case "EXTENSION_NOT_LATER":
      return "Choose a date after the current return-by date.";
    case "TOO_MANY_CHANGES":
      return `Too many changes. Try again in ${minutes(error)}.`;
    default:
      return "The Loan couldn't be updated. Check it and try again.";
  }
}

/** What a Borrow Request that couldn't be sent says. `card` names a line's card by its Edition id. */
export function sendMessage(
  cause: unknown,
  friend: string,
  card: (editionId: string) => string
): string {
  if (outcomeUnknown(cause))
    return "The request may not have been sent. Check your connection and try again.";
  const error = cause as SocialError;
  switch (error.code) {
    case "NOT_LENDABLE": {
      const available = String(error.detail.available ?? "0");
      const name = card(String(error.detail.edition_id ?? ""));
      return available === "0"
        ? `${friend} can't lend ${name} now.`
        : `${friend} can lend ${available} of ${name} now.`;
    }
    case "NOT_FRIENDS":
      return `${friend} isn't one of your Friends anymore.`;
    case "ACCOUNT_SUSPENDED":
      return SUSPENDED_NOTE;
    case "DECK_NOT_FOUND":
      return "That Deck is gone. Choose another, or none.";
    case "INVALID_RETURN_BY":
      return "Choose a return-by date from today on.";
    case "OFFER_CHANGED":
      return "The Loan terms changed. Review the current terms before trying again.";
    case "LOAN_CHANGED":
      return `${friend} already answered your earlier request. Send this one as a new request?`;
    case "TOO_MANY_CHANGES":
      return `Too many changes. Try again in ${minutes(error)}.`;
    default:
      return "The request couldn't be sent. Check it and try again.";
  }
}

/** Own held copies the lender's Decks count on, including allocated loose copies; never Borrowed Copies. */
export function loanDeckUseHint(
  use: { for_decks: string; need: string } | undefined
): string | null {
  if (!use) return null;
  const allocated = Number(use.for_decks);
  const need = Number(use.need);
  const parts: string[] = [];
  if (Number.isSafeInteger(allocated) && allocated > 0)
    parts.push(
      `Your Decks count on ${allocated} ${allocated === 1 ? "copy" : "copies"}.`
    );
  if (Number.isSafeInteger(need) && need > 0)
    parts.push(`Your Decks still need ${need}.`);
  return parts.join(" ") || null;
}

export const RECOVERY_TEXT = Object.freeze({
  lend_offer: "Your Lend Offer may not have been sent.",
  borrow_request: "Your Borrow Request may not have been sent.",
  move_borrowed: "Your Move of borrowed cards may not have finished.",
  start_return: "Your return may not have been started.",
  write_off: "Your Write-off may not have been saved.",
  all: "A Loan change may not have gone through.",
  replay: "Send it again",
  cancel: "Don't send it",
  check: "Check again",
  done: "It was sent.",
  voided: "It wasn't sent.",
  otherAccount:
    "This may have been sent from another account. Check your Loans there.",
  signIn: "Sign in as {name} to finish this.",
  signBackIn: "Sign back in to finish this.",
  busy: "This is being checked in another tab. Try again in a moment.",
  not_saved:
    "This couldn't be saved on this device, so it wasn't sent. Check your browser's settings for this site, then try again.",
  no_locks:
    "This browser can't send this safely. Update your browser, then try again.",
  settled_elsewhere: "This was already checked.",
  blockedDraft:
    "Your Borrow Request to {name} may not have been sent. Review it first.",
});
export function pendingHeadline(
  kind: import("./loanAttempt").DurableKind | null
): string {
  return kind === null ? RECOVERY_TEXT.all : RECOVERY_TEXT[kind];
}
export function signInAs(name: string | null): string {
  return name === null
    ? RECOVERY_TEXT.signBackIn
    : RECOVERY_TEXT.signIn.replace("{name}", name);
}
export function resultText(
  outcome: import("./loanIntents").FlowOutcome
): string | null {
  switch (outcome.kind) {
    case "done":
      return RECOVERY_TEXT.done;
    case "voided":
      return outcome.otherAccount
        ? RECOVERY_TEXT.otherAccount
        : RECOVERY_TEXT.voided;
    case "not_sent":
      return RECOVERY_TEXT.voided;
    case "busy":
    case "not_saved":
    case "no_locks":
    case "settled_elsewhere":
      return RECOVERY_TEXT[outcome.kind];
    default:
      return null;
  }
}

export function handoverConfirmText(loan: LoanView): string {
  if (loan.role === "lender") return "Mark as handed over";
  return loan.lines.reduce(
    (total, line) => total + Number(line.promised),
    0
  ) === 1
    ? "Yes, I have it"
    : "Yes, I have them";
}
export function returnConfirmText(lender: boolean, copies: number): string {
  return lender
    ? copies === 1
      ? "Yes, it's back"
      : "Yes, they're back"
    : copies === 1
      ? "Yes, I gave it back"
      : "Yes, I gave them back";
}

/** Success copy is chosen only after the command's own response confirms it. */
export function loanStepConfirmation(
  name: string,
  loan: LoanView
): string | null {
  const proposal = loan.kind === "lend_offer" ? "Lend Offer" : "Borrow Request";
  switch (name) {
    case "accept":
      return `${proposal} accepted.`;
    case "decline":
      return `${proposal} declined.`;
    case "withdraw":
      return `${proposal} withdrawn.`;
    case "cancel":
      return "Loan cancelled.";
    case "handover":
      return loan.role === "lender"
        ? "Marked as handed over."
        : loanCopies(loan) === 1
          ? "Confirmed you have it."
          : "Confirmed you have them.";
    case "confirm_return":
      return loan.other.collector_id === null &&
        loan.pending_return?.you_confirmed
        ? "Return finished."
        : "Return confirmed.";
    default:
      return null;
  }
}
