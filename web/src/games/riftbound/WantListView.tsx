import { useEffect, useId, useState, type MouseEvent } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "../../ui/Button";
import { DeckScopeMenu } from "../../ui/DeckScopeMenu";
import { Icon } from "../../ui/Icon";
import { COUNTING_OPTIONS } from "../../settings/wantListCounting";
import { Art } from "./DeckListViews";
import {
  CostSummary,
  LineCost,
  RowCost,
  SectionCost,
  totalCostSuffix,
  type CostLoad,
} from "../../prices/WantListCost";
import { MOBILE_QUERY, useMediaQuery } from "../../workspace/media";
import type {
  DeckWants,
  WantLine,
  WantList,
  WantRow,
  WantSection,
} from "./decks";
import type { Quantity } from "./quantity";
import { WantListBuy } from "./WantListBuy";
import { useWantListCost } from "./wantListCost";

/** Settings at its Decks section, where the counting is changed, when the entry has a Settings page. */
export type SettingsLink = { href: string; open: () => void };

type Load =
  { kind: "loading" } | { kind: "ready"; list: WantList } | { kind: "failed" };

const LINK =
  "inline-flex h-control items-center gap-1 rounded-control px-2 text-control font-medium text-accent-strong no-underline hover:bg-surface-raised phone:h-control-phone";

/** "1 card", "3 cards". */
const cards = (count: Quantity) =>
  `${count} ${count === "1" ? "card" : "cards"}`;

/** Where a line's counted copies are: "Have 1 in this Deck · 1 spare", plus "1 in Morning deck" for each other Deck
 * whose copies it counts. A line with nothing counted says why. Riftbound has no Loans, so nothing is lent or borrowed. */
export function countedText(
  line: WantLine,
  deckName: (deckId: string) => string
): string {
  const parts: string[] = [];
  if (line.held !== "0") parts.push(`${line.held} in this Deck`);
  if (line.spare !== "0") parts.push(`${line.spare} spare`);
  for (const from of line.countedFrom)
    parts.push(`${from.quantity} in ${deckName(from.deckId)}`);
  if (parts.length > 0) return `Have ${parts.join(" · ")}`;
  if (line.owned === "0") return "None owned";
  return line.owned === "1"
    ? "Your 1 is counted for another Deck"
    : `Your ${line.owned} are counted for other Decks`;
}

/**
 * The Want List inside Decks, as in Pokémon: what every Deck still needs from outside the Collection. A summary with
 * the cards to get, their estimated cost, how they are counted and Buy on TCGplayer; a Decks picker for All Decks or one
 * Deck (the scope lives in the address); one section per Deck, oldest first, with "Need N of M" and where the counted
 * copies are; and the combined total, a sticky column on desktop and a collapsed row on a phone, hidden when scoped to
 * one Deck. Costs are read after the page draws, and nothing waits for them. It has no Swap, Friends or trading, which
 * Riftbound doesn't have.
 */
export function WantListView({
  wants,
  scope,
  revision,
  onRead,
  onScope,
  onOpenDeck,
  deckHref,
  settings,
}: {
  wants: DeckWants;
  /** The Deck the address scopes the Want List to, or null for All Decks. */
  scope: string | null;
  /** The owner's inventory revision: a change reads the Want List again. */
  revision: number;
  /** The owner revision of the Want List answer shown, or null while it is read again or gone. */
  onRead: (ownerRevision: number | null) => void;
  onScope: (deckId: string | null) => void;
  onOpenDeck: (deckId: string) => void;
  deckHref: (deckId: string) => string;
  settings?: SettingsLink;
}) {
  const idBase = useId();
  const phone = useMediaQuery(MOBILE_QUERY);
  const [notice, setNotice] = useState("");
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  // The answer on screen stays while another scope or revision is read, so the Decks picker keeps the focus; what the
  // page is labelled and laid out as follows the scope that answer is for, never the chosen one.
  useEffect(() => {
    const controller = new AbortController();
    setLoad((previous) =>
      previous.kind === "ready" ? previous : { kind: "loading" }
    );
    wants.wantList(scope, controller.signal).then(
      (list) => {
        if (controller.signal.aborted) return;
        if (list) {
          onRead(list.ownerRevision);
          return setLoad({ kind: "ready", list });
        }
        // A Deck that isn't there any more (or an address that names none) shows All Decks, and says so.
        setNotice("That Deck wasn't found. Showing All Decks.");
        onScope(null);
      },
      () => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      }
    );
    return () => {
      controller.abort();
      onRead(null);
    };
  }, [wants, scope, revision, attempt]);
  const reread = () => setAttempt((n) => n + 1);
  const cost = useWantListCost(
    wants,
    load.kind === "ready" ? load.list : null,
    reread
  );
  const choose = (deckId: string | null) => {
    setNotice("");
    onScope(deckId);
  };

  if (load.kind === "failed")
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3">
        <p className="m-0 text-body">The Want List couldn't be loaded.</p>
        <Button
          onClick={() => {
            setLoad({ kind: "loading" });
            reread();
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (load.kind === "loading")
    return (
      <p
        role="status"
        data-page-loading=""
        className="m-0 text-body text-text-muted"
      >
        Loading the Want List…
      </p>
    );
  const status = (
    <p role="status" className="m-0 text-body text-warning empty:sr-only">
      {notice}
    </p>
  );
  if (load.list.decks.length === 0)
    return (
      <div className="flex flex-col gap-4">
        {status}
        <p className="m-0 text-body text-text-muted">
          No Decks yet. Create one on My Decks, and the Want List shows what it
          still needs.
        </p>
      </div>
    );

  const { list } = load;
  const names = new Map(list.decks.map((deck) => [deck.id, deck.name]));
  const deckName = (id: string) => names.get(id) ?? "another Deck";
  const scoped = list.deckId ? (names.get(list.deckId) ?? null) : null;
  const counting = COUNTING_OPTIONS.find(
    (option) => option.value === list.counting
  )!;
  const figure = (
    <dl className="m-0 flex min-w-0 max-w-full flex-col">
      <dt className="text-meta text-text-muted">
        {scoped ? "Needs" : "To Get"}
      </dt>
      <dd className="m-0 text-display font-semibold tabular-nums wrap-anywhere">
        {cards(list.toGet)}
      </dd>
    </dl>
  );
  const buy = (
    <WantListBuy wants={wants} list={list} scoped={scoped} onChanged={reread} />
  );
  const openDeck = (id: string, name: string) => (
    <a
      href={deckHref(id)}
      onClick={(event) => follow(event, () => onOpenDeck(id))}
      aria-label={`Open Deck ${name}`}
      className={LINK}
    >
      Open Deck
      <Icon icon={ChevronRight} />
    </a>
  );

  return (
    <div
      // Costs change the page's height once they are in, so Back waits for them before it settles where the page was.
      data-page-loading={cost.kind === "checking" ? "" : undefined}
      className={`flex min-w-0 flex-col gap-4 ${list.deckId ? "w-full max-w-[960px] self-center" : ""}`}
      aria-busy={list.deckId !== scope}
    >
      <section
        aria-labelledby={`${idBase}-summary`}
        className="flex min-w-0 flex-col gap-3"
      >
        <h2
          id={`${idBase}-summary`}
          className="m-0 text-heading font-semibold wrap-anywhere"
        >
          {scoped ? `Want List · ${scoped}` : "Want List"}
        </h2>
        {list.deckId ? (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
              {figure}
              {buy}
            </div>
            <CostSummary load={cost} compact />
            <div>
              {openDeck(list.sections[0].deckId, list.sections[0].name)}
            </div>
          </>
        ) : (
          <div className="flex min-w-0 flex-wrap items-start gap-x-8 gap-y-3">
            {figure}
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2">
              <CostSummary load={cost} />
              {buy}
            </div>
          </div>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-text-muted">
          <span>
            Counting:{" "}
            <strong className="font-semibold text-text">
              {counting.label}
            </strong>
            .
          </span>
          {settings && (
            <a
              href={settings.href}
              onClick={(event) => follow(event, settings.open)}
              className="inline-flex min-h-control max-w-full items-center rounded-control px-2 text-accent-strong underline phone:min-h-tap"
            >
              Change it in Settings
            </a>
          )}
          <details className="min-w-0 max-w-full">
            <summary className="min-h-control cursor-pointer rounded-control px-2 py-1 text-accent-strong phone:min-h-tap phone:py-3">
              How It Counts
            </summary>
            <p className="m-0 max-w-2xl pb-2 text-meta wrap-anywhere">
              {counting.explainer}
            </p>
          </details>
        </div>
      </section>
      <div className="border-b border-border pb-3 phone:pb-2">
        <DeckScopeMenu decks={list.decks} value={scope} onChange={choose} />
      </div>
      {status}
      <div
        className={
          list.deckId
            ? "flex min-w-0 flex-col gap-4"
            : "grid grid-cols-[minmax(0,1fr)_22rem] items-start gap-6 phone:grid-cols-1 phone:gap-4"
        }
      >
        {!list.deckId && (
          <CombinedTotal
            rows={list.combined}
            toGet={list.toGet}
            cost={cost}
            phone={phone}
            deckName={deckName}
          />
        )}
        <div className="col-start-1 row-start-1 flex min-w-0 flex-col gap-4 phone:row-start-2">
          {list.sections.map((section) => (
            <DeckSection
              key={section.deckId}
              section={section}
              cost={cost}
              scoped={!!list.deckId}
              deckName={deckName}
              openDeck={openDeck}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Follows an in-app link without a page load, unless a modifier asks for a new tab or window. */
function follow(event: MouseEvent, go: () => void) {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  go();
}

function DeckSection({
  section,
  cost,
  scoped,
  deckName,
  openDeck,
}: {
  section: WantSection;
  cost: CostLoad;
  scoped: boolean;
  deckName: (id: string) => string;
  openDeck: (id: string, name: string) => React.ReactNode;
}) {
  const idBase = useId();
  return (
    <section
      aria-labelledby={`${idBase}-deck`}
      // Beside the combined total on a tablet a Deck is as narrow as on a phone, and is laid out the same way.
      className="@container rounded-panel border border-border bg-surface"
    >
      {scoped ? (
        <h3 id={`${idBase}-deck`} className="sr-only">
          {section.name}
        </h3>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
          <h3
            id={`${idBase}-deck`}
            className="m-0 min-w-0 flex-1 text-body font-semibold wrap-anywhere phone:basis-full @max-xl:basis-full"
          >
            {section.name}
          </h3>
          {section.toGet !== "0" && (
            <span className="text-meta tabular-nums text-text-muted">
              {cards(section.toGet)} to get
            </span>
          )}
          <SectionCost load={cost} deckId={section.deckId} />
          {openDeck(section.deckId, section.name)}
        </div>
      )}
      {section.lines.length === 0 ? (
        <p className="m-0 border-t border-border px-4 py-3 text-body text-text-muted">
          <span aria-hidden="true">✓ </span>Nothing to get
        </p>
      ) : (
        <ul
          aria-label={`What ${section.name} needs`}
          className={`m-0 list-none p-0 ${scoped ? "" : "border-t border-border"}`}
        >
          {section.lines.map((line) => (
            <li
              key={line.editionId}
              className="grid grid-cols-[5rem_minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 border-b border-border px-4 py-3 last:border-b-0 phone:grid-cols-[5rem_minmax(0,1fr)] phone:grid-rows-[auto_1fr] @max-xl:grid-cols-[5rem_minmax(0,1fr)] @max-xl:grid-rows-[auto_1fr]"
            >
              <div className="phone:row-span-2 @max-xl:row-span-2">
                <Art edition={line} />
              </div>
              <div className="min-w-0">
                <p className="m-0 text-body font-medium wrap-anywhere">
                  {line.name}
                </p>
                <p className="m-0 text-meta text-text-muted wrap-anywhere">
                  {line.place}
                </p>
              </div>
              <div className="min-w-0 text-right phone:text-left @max-xl:text-left">
                <div className="flex min-w-0 flex-wrap items-baseline justify-end gap-x-2 phone:justify-start @max-xl:justify-start">
                  <p className="m-0 text-heading font-semibold tabular-nums text-accent-strong">
                    Need {line.need}{" "}
                    <span className="text-meta font-normal text-text-muted">
                      of {line.quantity}
                    </span>
                  </p>
                  <LineCost
                    load={cost}
                    deckId={section.deckId}
                    editionId={line.editionId}
                  />
                </div>
                <p className="m-0 text-meta text-text-muted wrap-anywhere">
                  {countedText(line, deckName)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The combined total: each card once, its need and the Decks that need it. */
function CombinedTotal({
  rows,
  toGet,
  cost,
  phone,
  deckName,
}: {
  rows: WantRow[];
  toGet: Quantity;
  cost: CostLoad;
  phone: boolean;
  deckName: (id: string) => string;
}) {
  const idBase = useId();
  const list =
    rows.length === 0 ? (
      <p className="m-0 text-body text-text-muted">
        Every Deck can be built from your Collection.
      </p>
    ) : (
      <ul aria-label="Cards to get" className="m-0 flex list-none flex-col p-0">
        {rows.map((row) => (
          <li
            key={row.editionId}
            className="flex min-w-0 items-start gap-3 border-b border-border py-2 last:border-b-0"
          >
            <span className="w-8 shrink-0 text-body font-semibold tabular-nums">
              {row.need}
            </span>
            <span className="w-13 shrink-0">
              <Art edition={row} thumb />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-body wrap-anywhere">{row.name}</span>
              <span className="text-meta text-text-muted wrap-anywhere">
                {row.place}
              </span>
              <span className="text-meta text-text-muted wrap-anywhere">
                {row.decks
                  .map((deck) => `${deckName(deck.deckId)} ${deck.need}`)
                  .join(" · ")}
              </span>
              <RowCost load={cost} editionId={row.editionId} />
            </span>
          </li>
        ))}
      </ul>
    );
  const title = `Combined Total (Decks Only) · ${cards(toGet)}${totalCostSuffix(cost)}`;
  if (phone)
    return (
      <details className="col-start-1 row-start-1 rounded-panel border border-border bg-surface">
        <summary className="flex min-h-tap cursor-pointer items-center px-4 text-body font-semibold">
          {title}
        </summary>
        <div className="border-t border-border px-4 pb-2">{list}</div>
      </details>
    );
  return (
    <aside
      aria-labelledby={`${idBase}-total`}
      className="sticky top-[calc(var(--space-4)+var(--layout-header-height))] col-start-2 row-start-1 flex flex-col gap-2 rounded-panel border border-border bg-surface p-4"
    >
      <h3 id={`${idBase}-total`} className="m-0 text-body font-semibold">
        {title}
      </h3>
      {list}
    </aside>
  );
}
