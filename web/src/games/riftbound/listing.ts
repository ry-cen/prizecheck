import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Where a listing's next step starts. Only the reader that gave it out looks inside. */
export type Cursor = object;

/** A later step no longer continues the listing its cursor came from: the Collection or the Catalog changed since. */
export class ListingChanged extends Error {
  constructor(readonly what: "collection" | "catalog") {
    super(`The ${what} changed between steps`);
    this.name = "ListingChanged";
  }
}

/** One answer: what it says of the whole listing, its rows, and where the next step starts, or null at the end. */
export type Step<Head, Row> = { head: Head; rows: Row[]; next: Cursor | null };

/** Reads the step that starts at `after`, or the first one. */
export type ReadStep<Head, Row> = (
  signal: AbortSignal,
  after?: Cursor
) => Promise<Step<Head, Row>>;

/** A listing read so far: its steps joined, in order. */
type Listing<Head, Row> = {
  /** The first answer, whose head speaks for the whole listing. */
  first: Step<Head, Row>;
  rows: Row[];
  next: Cursor | null;
  steps: number;
  /** The `refreshOn` it was read under. */
  at: unknown;
};

/** The listings a visit has read, by key, so returning to one shows its rows at once. The least recently read goes
 * first: every search term is a listing. */
export class ListingCache {
  private readonly kept = new Map<string, Listing<unknown, unknown>>();
  constructor(private readonly limit = 12) {}
  get<Head, Row>(key: string) {
    return this.kept.get(key) as Listing<Head, Row> | undefined;
  }
  set(key: string, listing: Listing<unknown, unknown>) {
    this.kept.delete(key);
    this.kept.set(key, listing);
    if (this.kept.size > this.limit)
      this.kept.delete(this.kept.keys().next().value!);
  }
  delete(key: string) {
    this.kept.delete(key);
  }
}

type Changed = ListingChanged["what"] | null;
/** `ask` is what the state answers: a newer one makes its rows an earlier answer. */
type State<Head, Row> = { key: string; ask: object | null } & (
  | { phase: "loading"; steps: number }
  /** The first read or a refresh failed; Retry reads the same `steps` again. */
  | { phase: "failed"; steps: number; error: unknown }
  | {
      phase: "idle" | "loading more" | "refreshing" | "failed more";
      listing: Listing<Head, Row>;
      /** What changed elsewhere when the rows shown replaced earlier ones. */
      changed: Changed;
    }
);

const sameStep = (
  a: Step<unknown, unknown>,
  b: Step<unknown, unknown>
): boolean =>
  JSON.stringify([a.head, a.rows]) === JSON.stringify([b.head, b.rows]);

/** The listing with its next step. A row it already has means the steps were cut from different listings. */
function join<Head, Row>(
  listing: Listing<Head, Row>,
  step: Step<Head, Row>,
  id?: (row: Row) => string
): Listing<Head, Row> {
  if (id) {
    const seen = new Set(listing.rows.map(id));
    if (step.rows.some((row) => seen.has(id(row))))
      throw new ListingChanged("catalog");
  }
  return {
    ...listing,
    rows: [...listing.rows, ...step.rows],
    next: step.next,
    steps: listing.steps + 1,
  };
}

/**
 * A gallery's listing, read a step at a time as the collector scrolls. A new `key` starts another listing and drops
 * every answer of the old one, whenever it arrives. `refreshOn` changes after the collector's own write or a Reload: the
 * rows stay on screen (`refreshing`) while as many steps are read again, then change once, so the collector keeps their
 * place. A step that finds the listing changed elsewhere does the same and says so (`changed`).
 *
 * A listing shown again, by its key or after another tab, is checked by its first step and read again only when that
 * differs.
 */
export function useListing<Head, Row>({
  key,
  read,
  id,
  active,
  refreshOn,
  cache,
}: {
  key: string;
  /** Keep it the same while `key` and the reader are. */
  read: ReadStep<Head, Row>;
  /** A row's id, for a listing that can never repeat one. */
  id?: (row: Row) => string;
  active: boolean;
  refreshOn: unknown;
  cache?: ListingCache;
}) {
  const [kept] = useState(() => cache ?? new ListingCache());
  const [attempt, setAttempt] = useState(0);
  const ask = useMemo(() => ({}), [key, read, active, refreshOn, attempt]);
  const opening = (): State<Head, Row> => {
    const listing = kept.get<Head, Row>(key);
    return listing
      ? { key, ask: null, phase: "refreshing", listing, changed: null }
      : { key, ask: null, phase: "loading", steps: 1 };
  };
  const [held, setHeld] = useState(opening);
  const state = held.key === key ? held : opening();
  // What was published last, which a second loadMore before the next render must see.
  const live = useRef(state);
  /** Reads the next step for the ask under way; null while nothing is asked. */
  const more = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const publish = (next: State<Head, Row>) => {
      if (signal.aborted) return;
      live.current = next;
      setHeld(next);
    };
    const show = (
      phase: "idle" | "loading more" | "refreshing" | "failed more",
      listing: Listing<Head, Row>,
      changed: Changed
    ) => publish({ key, ask, phase, listing, changed });
    const settle = (listing: Listing<Head, Row>, changed: Changed) => {
      if (signal.aborted) return;
      kept.set(key, listing);
      show("idle", listing, changed);
    };
    const step = async (after?: Cursor) => {
      const answer = await read(signal, after);
      signal.throwIfAborted();
      return answer;
    };
    /** As many steps from the start, all from one listing; one that changes on the way is started again once. */
    const walk = async (steps: number, first?: Step<Head, Row>) => {
      for (let again = false; ; again = true) {
        try {
          const start = (!again && first) || (await step());
          let listing: Listing<Head, Row> = {
            first: start,
            rows: start.rows,
            next: start.next,
            steps: 1,
            at: refreshOn,
          };
          while (listing.next && listing.steps < steps)
            listing = join(listing, await step(listing.next), id);
          return listing;
        } catch (error) {
          if (again || !(error instanceof ListingChanged)) throw error;
        }
      }
    };
    /** Settles what `run` reads, or fails with as many `steps` for Retry to read. */
    const attemptTo = async (
      steps: number,
      changed: Changed,
      run: () => Promise<Listing<Head, Row>>
    ) => {
      try {
        settle(await run(), changed);
      } catch (error) {
        if (signal.aborted) return;
        kept.delete(key);
        publish({ key, ask, phase: "failed", steps, error });
      }
    };
    const loadNext = async (listing: Listing<Head, Row>, changed: Changed) => {
      if (!listing.next) return;
      show("loading more", listing, changed);
      try {
        settle(join(listing, await step(listing.next), id), changed);
      } catch (error) {
        if (!(error instanceof ListingChanged))
          return show("failed more", listing, changed);
        show("refreshing", listing, null);
        await attemptTo(listing.steps, error.what, () => walk(listing.steps));
      }
    };
    more.current = () => {
      const now = live.current;
      if (now.phase === "idle" || now.phase === "failed more")
        void loadNext(now.listing, now.changed);
    };

    const before = live.current.key === key ? live.current : opening();
    if (before.phase === "loading" || before.phase === "failed") {
      publish({ key, ask, phase: "loading", steps: before.steps });
      void attemptTo(before.steps, null, () => walk(before.steps));
    } else {
      const { listing } = before;
      show("refreshing", listing, null);
      void attemptTo(listing.steps, null, async () => {
        if (listing.at !== refreshOn) return walk(listing.steps);
        const first = await step();
        return sameStep(first, listing.first)
          ? listing
          : walk(listing.steps, first);
      });
    }
    return () => {
      controller.abort();
      more.current = null;
    };
  }, [ask]);

  const listing = "listing" in state ? state.listing : null;
  const refreshing =
    !!listing && (state.ask !== ask || state.phase === "refreshing");
  const failedMore = state.phase === "failed more" && !refreshing;
  return {
    /** Undefined until the first answer. */
    head: listing?.first.head,
    rows: listing ? listing.rows : (NONE as Row[]),
    failed: state.phase === "failed",
    error: state.phase === "failed" ? state.error : undefined,
    /** The rows shown came from an earlier read; a newer one is under way, or starts when the view is shown. */
    refreshing,
    loadingMore: state.phase === "loading more" && !refreshing,
    /** The rows shown may still change or grow without the collector asking. */
    busy: refreshing || state.phase === "loading more",
    /** The last step asked for failed: nothing more is asked for until Retry. */
    failedMore,
    /** The listing goes on past the rows shown. */
    unfinished: !!listing?.next,
    /** The next step can be asked for now. */
    canLoad: state.phase === "idle" && !refreshing && !!listing?.next,
    /** The rows took more than one step. */
    grew: !!listing && listing.steps > 1,
    changed: "changed" in state && !refreshing ? state.changed : null,
    loadMore: useCallback(() => {
      if (live.current.phase === "idle") more.current?.();
    }, []),
    /** Repeats whichever read failed. */
    retry: useCallback(() => {
      if (live.current.phase === "failed more") more.current?.();
      else setAttempt((n) => n + 1);
    }, []),
  };
}
const NONE: unknown[] = [];

/** What a view needs of its listing to show the end of its gallery. */
export type ListingState = Omit<
  ReturnType<typeof useListing<unknown, unknown>>,
  "head" | "rows"
>;
