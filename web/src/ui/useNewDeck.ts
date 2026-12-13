import { useEffect, useRef, useState } from "react";
import type { RenameAttempt, RenameOutcome } from "./HeadingField";
import { SAVED, type SaveState } from "./SaveStatus";

/** What sending a new Deck's create came to, in either game. `unknown`: no answer, or one that doesn't say whether the
 * Deck was made, so only the same attempt (name and key) may be sent again. */
export type CreateOutcome<Deck> =
  | { kind: "created"; deck: Deck }
  | { kind: "conflict" }
  | { kind: "invalid" }
  | { kind: "unknown" };

type Attempt = {
  name: string;
  key: string;
  /** The generated name's number ("New Deck" is 1, "New Deck 2" is 2), or null for a name the collector gave. */
  generated: number | null;
};

type Creation<Deck> =
  | { kind: "draft" }
  | { kind: "sending"; attempt: Attempt }
  | { kind: "unknown"; attempt: Attempt }
  | { kind: "created"; deck: Deck };

export const generatedDeckName = (n: number) =>
  n === 1 ? "New Deck" : `New Deck ${n}`;

const UNKNOWN =
  "The Deck couldn't be created. Check your connection and try again.";

/**
 * A Deck opened with New Deck (#874), the same in every game: nothing exists until the collector commits a name in the
 * heading (`named`, the HeadingField rename's `send` while there is no Deck) or adds a first card (`unnamed`), which
 * creates it as "New Deck", or "New Deck 2" and so on while another root Location has the name. One create at a time:
 * a card added while a named create is on its way waits for it, and makes the Deck itself only if that create is
 * refused. A create with no answer is sent again only as the same attempt, so it makes one Deck.
 */
export function useNewDeck<Deck>(options: {
  create: (name: string, key: string) => Promise<CreateOutcome<Deck>>;
  onCreated: (deck: Deck) => void;
}) {
  const [state, setState] = useState<Creation<Deck>>({ kind: "draft" });
  const current = useRef(state);
  const live = useRef(options);
  live.current = options;
  // A card was added while a named create was on its way.
  const wanted = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function set(next: Creation<Deck>) {
    current.current = next;
    if (mounted.current) setState(next);
  }

  async function send(attempt: Attempt): Promise<CreateOutcome<Deck>> {
    set({ kind: "sending", attempt });
    const outcome = await live.current.create(attempt.name, attempt.key);
    if (outcome.kind === "created") {
      set({ kind: "created", deck: outcome.deck });
      if (mounted.current) live.current.onCreated(outcome.deck);
    } else if (outcome.kind === "unknown") set({ kind: "unknown", attempt });
    else set({ kind: "draft" });
    return outcome;
  }

  async function sendUnnamed(attempt: Attempt) {
    for (let next = attempt; ;) {
      const outcome = await send(next);
      // A generated name is never invalid; should it be refused anyway, the card waits where Try again can say so.
      if (outcome.kind === "invalid") set({ kind: "unknown", attempt: next });
      // A page left meanwhile makes no more Decks.
      if (outcome.kind !== "conflict" || !mounted.current) return;
      const n = (next.generated ?? 1) + 1;
      next = {
        name: generatedDeckName(n),
        key: crypto.randomUUID(),
        generated: n,
      };
    }
  }

  function unnamed() {
    const now = current.current.kind;
    if (now === "created") return;
    if (now !== "draft") {
      wanted.current = true;
      return;
    }
    void sendUnnamed({
      name: generatedDeckName(1),
      key: crypto.randomUUID(),
      generated: 1,
    });
  }

  async function named({ name, key }: RenameAttempt): Promise<RenameOutcome> {
    const outcome = await send({ name, key, generated: null });
    if (outcome.kind === "created") return { kind: "saved" };
    if (outcome.kind === "unknown")
      return { kind: "unknown", message: UNKNOWN };
    if (wanted.current && mounted.current) {
      wanted.current = false;
      unnamed();
    }
    return {
      kind: "refused",
      final: true,
      message:
        outcome.kind === "conflict"
          ? "Choose a different Deck name."
          : "Enter a valid Deck name.",
    };
  }

  // A named create's progress and refusals are the heading's (HeadingField's rename); a generated one's are here.
  const generated =
    (state.kind === "sending" || state.kind === "unknown") &&
    state.attempt.generated !== null
      ? state
      : null;
  const save: SaveState =
    generated?.kind === "sending"
      ? { kind: "saving" }
      : generated?.kind === "unknown"
        ? { kind: "failed", retry: null }
        : SAVED;
  return {
    /** The Deck once it is made, else null. */
    deck: state.kind === "created" ? state.deck : null,
    /** A create is on its way or waits for Try again: the name can't change until it settles. */
    pending: state.kind === "sending" || state.kind === "unknown",
    named,
    unnamed,
    /** The save label's part for a generated create; its notice offers Try again. */
    save,
    /** A generated create got no answer: what to say, beside a Try again that sends it again. */
    notice: generated?.kind === "unknown" ? UNKNOWN : "",
    retry: () => {
      const now = current.current;
      if (now.kind === "unknown" && now.attempt.generated !== null)
        void sendUnnamed(now.attempt);
    },
  };
}
