import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  getCatalogSets,
  type BrowseFormat,
  type BrowseKind,
  type CatalogSet,
} from "../catalog_browse_generated";
import { Dialog } from "../../../ui/Dialog";
import { Icon } from "../../../ui/Icon";
import { SearchField } from "../../../ui/SearchField";
import {
  FoldedFilters,
  showFilter,
  type FoldedFilter,
} from "../../../ui/FoldedFilters";
import { FORMATS, KINDS } from "./browseText";
import { eraKeyOf, groupSetsByEra, hasEras, type SetEra } from "./setEras";
import { ScrollArea } from "../../../ui/ScrollArea";

type Props = {
  /** The search box the Filters button sits beside. */
  search: ReactNode;
  format: BrowseFormat | null;
  onFormat: (format: BrowseFormat | null) => void;
  kind: BrowseKind | null;
  onKind: (kind: BrowseKind | null) => void;
  set: CatalogSet | null;
  onSet: (set: CatalogSet | null) => void;
  owned: boolean;
  onOwned: (owned: boolean) => void;
};

/** A row's "off" choice, first. */
const ANY = { value: "", label: "Any" };
const FORMAT_OPTIONS = [ANY, ...FORMATS];
const KIND_OPTIONS = [ANY, ...KINDS];

/**
 * Catalog's search box with its Filters button (spec "Catalog": filters; #895): Show, Format, Card Type and Set fold
 * into the button's panel, and the ones that are on show as chips under the search. The set chip opens the set picker.
 */
export function CatalogFilters({
  search,
  format,
  onFormat,
  kind,
  onKind,
  set,
  onSet,
  owned,
  onOwned,
}: Props) {
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLButtonElement>(null);
  const filters: FoldedFilter[] = [
    showFilter(owned, onOwned),
    {
      label: "Format",
      options: FORMAT_OPTIONS,
      value: format ?? "",
      off: "",
      onChange: (value) =>
        onFormat(FORMATS.find((o) => o.value === value)?.value ?? null),
    },
    {
      label: "Card Type",
      options: KIND_OPTIONS,
      value: kind ?? "",
      off: "",
      onChange: (value) =>
        onKind(KINDS.find((o) => o.value === value)?.value ?? null),
    },
    {
      label: "Set",
      value: set?.set_id ?? "",
      off: "",
      chosen: set?.set_name ?? "Any Set",
      // A chip's × is the only change made here; the picker chooses a set.
      onChange: () => onSet(null),
      pick: () => setPicking(true),
      pickerRef: picker,
    },
  ];

  return (
    <>
      <FoldedFilters search={search} filters={filters} />
      <SetPicker
        open={picking}
        current={set}
        returnFocus={picker}
        onClose={() => setPicking(false)}
        onPick={(next) => {
          setPicking(false);
          onSet(next);
        }}
      />
    </>
  );
}

const SET_ROW =
  "box-border m-0 flex min-h-control w-full cursor-pointer items-center justify-between gap-3 rounded-control border border-transparent bg-transparent px-2 py-1 text-left font-sans text-control text-text hover:bg-surface-raised aria-pressed:border-accent-border aria-pressed:bg-surface-selected aria-pressed:text-accent-strong phone:min-h-tap";

/**
 * The set picker: every set in the catalog with a box that narrows the list. Sets sit in collapsible folders by era,
 * newest first (setEras.ts); all folders are closed on open except the one holding the chosen set, and typing in the
 * box opens every folder that still has a match. Until a catalog import has named the eras, the list is flat, A–Z.
 */
/** How long the set list stays fresh while the page lives. */
const SETS_STALE_MS = 5 * 60 * 1000;

function SetPicker({
  open,
  current,
  returnFocus,
  onClose,
  onPick,
}: {
  open: boolean;
  current: CatalogSet | null;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onPick: (set: CatalogSet | null) => void;
}) {
  const [sets, setSets] = useState<CatalogSet[] | null>(null);
  const [failed, setFailed] = useState(false);
  const fetchedAt = useRef(0);
  const reading = useRef(false);
  const hadSets = useRef(false);
  hadSets.current = sets !== null;
  const [filter, setFilter] = useState("");
  // The folders the collector flipped from their starting state (closed, or open while a filter is typed).
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setFilter("");
    setFlipped(new Set());
    // A list read a while ago is shown at once and read again behind it (#196): the catalog is refreshed from time to time.
    if (sets && Date.now() - fetchedAt.current < SETS_STALE_MS) return;
    if (reading.current) return;
    reading.current = true;
    setFailed(false);
    getCatalogSets()
      .then((list) => {
        fetchedAt.current = Date.now();
        setSets(list.sets);
      })
      .catch(() => {
        // A stale list stays usable when its refresh fails.
        if (!hadSets.current) setFailed(true);
      })
      // A read that finishes after the picker closed still keeps its list for the next opening.
      .finally(() => {
        reading.current = false;
      });
    // `sets` is read only to see whether a list is already shown; its own arrival must not run this again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const wanted = filter.trim().toLowerCase();
  const shown = (sets ?? []).filter(
    (entry) =>
      !wanted ||
      entry.set_name.toLowerCase().includes(wanted) ||
      entry.set_id.toLowerCase().startsWith(wanted) ||
      entry.set_code.toLowerCase().startsWith(wanted)
  );
  const eras = sets && hasEras(sets) ? groupSetsByEra(shown) : null;
  const startsOpen = (era: SetEra) =>
    wanted !== "" || era.key === eraKeyOf(current);
  const isOpen = (era: SetEra) => startsOpen(era) !== flipped.has(era.key);
  const flip = (key: string) =>
    setFlipped((before) => {
      const next = new Set(before);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const setRow = (entry: CatalogSet) => (
    <li key={entry.set_id}>
      <button
        type="button"
        aria-pressed={current?.set_id === entry.set_id}
        className={SET_ROW}
        onClick={() => onPick(entry)}
      >
        <span className="min-w-0 truncate">{entry.set_name}</span>
        <span className="shrink-0 text-meta text-text-subtle tabular-nums">
          {entry.set_code} · {entry.printings.toLocaleString()}
        </span>
      </button>
    </li>
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Choose a Set"
      closeLabel="Close set picker"
      returnFocus={returnFocus}
    >
      <div className="flex flex-col gap-3">
        <SearchField
          label="Filter sets"
          placeholder="Set name or code"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setFlipped(new Set()); // folders start again from the new filter's state
          }}
          data-autofocus=""
        />
        {failed ? (
          open ? (
            <p role="alert" className="m-0 text-body text-danger">
              Sets are unavailable. Please retry.
            </p>
          ) : null
        ) : !sets ? (
          open ? (
            <p role="status" className="m-0 text-body text-text-muted">
              Loading sets…
            </p>
          ) : null
        ) : (
          <ul
            aria-label="Sets"
            className="m-0 flex list-none flex-col gap-0.5 p-0"
          >
            <li>
              <button
                type="button"
                aria-pressed={current === null}
                className={SET_ROW}
                onClick={() => onPick(null)}
              >
                Any Set
              </button>
            </li>
            {eras
              ? eras.map((era) => (
                  <li key={era.key}>
                    <button
                      type="button"
                      aria-expanded={isOpen(era)}
                      className={`${SET_ROW} font-semibold`}
                      onClick={() => flip(era.key)}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Icon
                          icon={isOpen(era) ? ChevronDown : ChevronRight}
                          size={16}
                        />
                        <span className="min-w-0 truncate">{era.name}</span>
                      </span>
                      <span className="shrink-0 text-meta font-normal text-text-subtle tabular-nums">
                        {era.sets.length.toLocaleString()}
                        <span className="sr-only">
                          {era.sets.length === 1 ? " set" : " sets"}
                        </span>
                      </span>
                    </button>
                    {isOpen(era) && (
                      <ul
                        aria-label={era.name}
                        className="m-0 mt-0.5 flex list-none flex-col gap-0.5 p-0 pl-4"
                      >
                        {era.sets.map(setRow)}
                      </ul>
                    )}
                  </li>
                ))
              : shown.map(setRow)}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
