/**
 * A Catalog's batch add, for any game: the CardPopup's Add N and the add bar's Add N cards go through addWith, and the
 * game's AddSender sends the request.
 *
 * It keeps the command it sent after a failure whose outcome is unknown (a dropped connection, a 5xx), and sends
 * exactly that command again on the next press, with the same idempotency key, so the server replays it instead of
 * adding twice.
 */

/** Copies of one Card Edition to add. */
export type AddItem = { editionId: string; quantity: number };

/** A batch add as sent: one Location, its items in order, and the key that makes a resend replay it. */
export type AddCommand = {
  locationId: string;
  /** The Location's path, for messages. */
  path: string;
  items: readonly AddItem[];
  key: string;
};

/** A batch add's outcome. `R` is what the game's API answers for an add that happened. */
export type AddOutcome<R> =
  | ({
      ok: true;
      /** What was added: this call's items, or the earlier uncertain batch's when `settledEarlier`. */
      locationId: string;
      path: string;
      items: readonly AddItem[];
      /** An earlier batch that may have completed was replayed first; the items of this call were not sent. */
      settledEarlier: boolean;
    } & R)
  | {
      ok: false;
      code: string;
      /** The Card Edition the API refused (unavailable, or its stack would overflow), when it named one. */
      editionId: string | null;
      retry: boolean;
    };

/** How a game sends one batch add command, and reads the code and Card Edition out of a refusal. The command's key is
 * its idempotency key: a resend under it replays the add instead of adding again. */
export type AddSender<R> = {
  send(command: AddCommand): Promise<R>;
  refusal(cause: unknown): { code: string; editionId: string | null };
};

function sameItems(a: readonly AddItem[], b: readonly AddItem[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, index) =>
        item.editionId === b[index].editionId &&
        item.quantity === b[index].quantity
    )
  );
}

function succeeded<R>(
  command: AddCommand,
  receipt: R,
  settledEarlier: boolean
): AddOutcome<R> {
  return {
    ok: true,
    locationId: command.locationId,
    path: command.path,
    items: command.items,
    settledEarlier,
    ...receipt,
  };
}

/** The codes the batch handler itself answers before it commits anything (api/app/core/inventory/holdings.py), under the owner lock:
 * a refusal with one of them proves the batch never committed. A status alone proves nothing: a gateway's 401, 403 or
 * 429, or a 422 without a code (the request's shape), can come while the earlier send is still being worked on. */
const REFUSED_FOR_GOOD: ReadonlySet<string> = new Set([
  "LOCATION_NOT_FOUND",
  "EDITION_UNAVAILABLE",
  "QUANTITY_OVERFLOW",
  "DUPLICATE_ADD_ITEM",
  "INVALID_QUANTITY",
]);

/** The answer for a key whose replay row no longer says what it did: resending can never settle it. */
export const OUTCOME_UNAVAILABLE = "REPLAY_OUTCOME_UNAVAILABLE";

export type OutcomeKind = "added" | "refused" | "unknown" | "lost";
export function outcomeKind(o: AddOutcome<unknown>): OutcomeKind {
  if (o.ok) return "added";
  if (REFUSED_FOR_GOOD.has(o.code)) return "refused";
  return o.code === OUTCOME_UNAVAILABLE ? "lost" : "unknown";
}

function failed(refusal: {
  code: string;
  editionId: string | null;
}): Extract<AddOutcome<unknown>, { ok: false }> {
  const { code, editionId } = refusal;
  return {
    ok: false,
    code,
    editionId,
    // Only the handler's own refusals end the command; the unavailable outcome can't be resent, so it ends too (its copy
    // says the add may have completed).
    retry: !REFUSED_FOR_GOOD.has(code) && code !== OUTCOME_UNAVAILABLE,
  };
}

/** Sends one batch add through a game's `sender`.
 *
 * A batch that may have completed (its outcome unknown) is never left behind by a different one (#196): the server
 * replays it only under its own key, so a changed batch under a new key would add the first one's copies again. When
 * the items differ, the earlier command is sent again first. If that completes, its result is returned with
 * `settledEarlier` and the changed items wait for the next call; if its outcome is still unknown, so is the answer
 * (`retry`), and nothing new is sent. */
export async function addWith<R>(
  sender: AddSender<R>,
  locationId: string,
  path: string,
  items: readonly AddItem[],
  pending: { current: AddCommand | null },
  onSubmitting?: (items: readonly AddItem[], command: AddCommand) => void
): Promise<AddOutcome<R>> {
  const previous = pending.current;
  if (
    previous &&
    !(previous.locationId === locationId && sameItems(previous.items, items))
  ) {
    try {
      onSubmitting?.(previous.items, previous);
      const result = await sender.send(previous);
      pending.current = null;
      return succeeded(previous, result, true);
    } catch (cause) {
      const outcome = failed(sender.refusal(cause));
      if (outcome.retry) return outcome;
      // The handler refused it for good (so it never committed): the new batch goes on its own. When it can no longer
      // say what happened, the add may have completed, so nothing new is sent.
      pending.current = null;
      if (outcome.code === OUTCOME_UNAVAILABLE) return outcome;
    }
  }
  const command = pending.current ?? {
    locationId,
    path,
    items: [...items],
    key: crypto.randomUUID(),
  };
  pending.current = command;
  try {
    onSubmitting?.(command.items, command);
    const result = await sender.send(command);
    pending.current = null;
    return succeeded(command, result, false);
  } catch (cause) {
    const outcome = failed(sender.refusal(cause));
    if (!outcome.retry) pending.current = null;
    return outcome;
  }
}
