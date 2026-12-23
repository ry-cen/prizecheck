import { useId, type ReactNode } from "react";
import { copies } from "./catalogText";

/** A card popup's section heading and its quiet lines, the same in every game. */
export const HEADING = "m-0 text-meta font-semibold text-text-muted";
export const META = "m-0 text-meta text-text-muted";

const EDITION =
  "box-border m-0 flex min-h-control w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-control border border-solid border-border-strong bg-surface-raised px-2 py-1 text-left font-sans text-meta text-text enabled:hover:border-control-outline aria-pressed:border-accent-border aria-pressed:bg-surface-selected phone:min-h-control-phone";

/** Location paths in reading order: "Binder 2" before "Binder 10". */
const byPath = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export type EditionChoice = {
  id: string;
  /** What tells it from the card's other Editions: its Variant. */
  label: string;
  /** Copies the collector owns, null while unknown, or undefined where nobody's copies are shown (signed out). */
  owned?: bigint | null;
  /** After the label, such as where it sits in its set. */
  place?: string;
  /** After the copies, such as its price and badges. */
  extra?: ReactNode;
};

/** The card's Editions as toggle buttons. `children` sits under them. */
export function EditionPicker({
  editions,
  selectedId,
  onSelect,
  children,
}: {
  editions: readonly EditionChoice[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <h3 id={headingId} className={HEADING}>
        Editions
      </h3>
      <div
        role="group"
        aria-labelledby={headingId}
        className="flex flex-col gap-1"
      >
        {editions.map((edition) => (
          <button
            key={edition.id}
            type="button"
            aria-pressed={edition.id === selectedId}
            onClick={() => onSelect(edition.id)}
            className={EDITION}
          >
            <span className="font-semibold">{edition.label}</span>
            {edition.place && (
              <span className="text-text-muted">{edition.place}</span>
            )}
            {edition.owned !== undefined && (
              <span className="text-text-muted tabular-nums">
                {edition.owned === null
                  ? "Copies owned unknown"
                  : edition.owned > 0n
                    ? `${edition.owned.toLocaleString()} owned`
                    : "Not owned"}
              </span>
            )}
            {edition.extra}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

export type CopiesByLocation =
  | { state: "loading" | "failed" }
  | {
      state: "ready";
      places: readonly { id: string; quantity: bigint; path: string }[];
    };

/** Where the picked Edition's copies are: each Location that holds some, by path. */
export function WhereCopiesAre({ where }: { where: CopiesByLocation }) {
  const headingId = useId();
  const leaves =
    where.state === "ready"
      ? [...where.places].sort((a, b) => byPath.compare(a.path, b.path))
      : [];
  const total = leaves.reduce((sum, leaf) => sum + leaf.quantity, 0n);
  return (
    <div className="flex flex-col gap-1">
      <h3 id={headingId} className={HEADING}>
        Where Your Copies Are
      </h3>
      <p className={`${META} tabular-nums`}>
        {where.state === "loading"
          ? "Counting copies owned…"
          : where.state === "failed"
            ? "Copies owned unavailable"
            : total > 0n
              ? `${copies(total.toLocaleString())} owned`
              : "You don't own this Edition yet."}
      </p>
      {leaves.length > 0 && (
        <ul
          aria-label="Copies by location"
          className="m-0 flex list-none flex-col gap-0.5 p-0 text-meta tabular-nums text-text-muted"
        >
          {leaves.map((leaf) => (
            <li key={leaf.id}>
              <span className="font-semibold text-text">
                {leaf.quantity.toLocaleString()}
              </span>{" "}
              in {leaf.path}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
