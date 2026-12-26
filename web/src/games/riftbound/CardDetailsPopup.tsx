import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  EditionPicker,
  HEADING,
  META,
  WhereCopiesAre,
  type CopiesByLocation,
} from "../../catalog/cardDetails";
import { Button } from "../../ui/Button";
import { CardArt, CardPopup } from "../../ui/CardPopup";
import { FormatStandings } from "../../ui/FormatStandings";
import { indexLocations } from "../../workspace/locationTree";
import {
  failureKind,
  place,
  type CardDetail,
  type CardEdition,
  type CardStandings,
  type CatalogReader,
  type Edition,
} from "./catalog";
import type { CollectionReader } from "./collection";
import type { ListingState } from "./listing";
import { ZERO } from "./quantity";
import { useRead } from "./read";
import { TILE_PRICE } from "../../prices/EditionPrice";
import { EditionPrice } from "./EditionPrice";

/** The open card, and the Edition of it that is shown. */
export type ShownCard = {
  /** undefined while loading; null when the Edition isn't in the Catalog. */
  card: CardDetail | null | undefined;
  edition: CardEdition | null;
  failure: "denied" | "failed" | null;
  retry: () => void;
};

/**
 * The card for Edition `id` ("" while the popup is closed), read again when `revision` changes. Picking another Edition
 * of the card on screen keeps the card there while that Edition's own answer is on its way, or when it can't be read.
 */
export function useShownCard(
  reader: CatalogReader,
  id: string,
  active: boolean,
  revision: number
): ShownCard {
  const read = useRead(
    `riftbound:edition:${id}`,
    useCallback(
      (signal) => reader.detail(id, signal),
      // `revision` isn't read here: a new revision reads the card again.
      [reader, id, revision]
    ),
    active && !!id
  );
  const last = useRef<CardDetail | null>(null);
  if (read.value) last.current = read.value;
  const kept = last.current?.editions.some((e) => e.id === id)
    ? last.current
    : undefined;
  const card = read.value === undefined ? kept : read.value;
  const denied = read.failed && failureKind(read.error) === "denied";
  return {
    card,
    edition: denied ? null : (card?.editions.find((e) => e.id === id) ?? null),
    failure: denied ? "denied" : read.failed && !card ? "failed" : null,
    retry: read.retry,
  };
}

/**
 * The labels a version's name ends in ("Signature"), then its finish unless a label already says it ("Metal, Prize
 * Wall"); the plain card has only its finish.
 */
export function versionLabel(edition: Edition): string {
  const ending = /(?:\s*\([^()]*\))+$/.exec(edition.name)?.[0] ?? "";
  const labels = [...ending.matchAll(/\(([^()]*)\)/g)].map((m) => m[1]);
  const told = labels.some(
    (l) => l.toLowerCase() === edition.finish.toLowerCase()
  );
  return [labels.join(", "), told ? "" : edition.finish]
    .filter(Boolean)
    .join(" · ");
}

/** Cards from the last loaded one at which ‹ › asks for the next step ahead of time. */
const STEP_AHEAD = 5;

/** A card with more Editions than this opens with only some of them listed. */
export const MANY_EDITIONS = 6;

/** The Editions listed first: the ones at the top, those the collector owns and the ones in `keep`, in their order. */
export function firstEditions(
  editions: readonly CardEdition[],
  keep: readonly string[]
): readonly CardEdition[] {
  if (editions.length <= MANY_EDITIONS) return editions;
  return editions.filter(
    (e, index) =>
      index < MANY_EDITIONS - 1 || e.owned !== ZERO || keep.includes(e.id)
  );
}

type Props = ShownCard & {
  open: boolean;
  /** The Edition shown. */
  id: string;
  /** The cards ‹ › steps through: the ones loaded of `total`, the rest loading as the collector nears them. */
  rows: readonly Edition[];
  total: number;
  listing: Pick<
    ListingState,
    "canLoad" | "unfinished" | "failedMore" | "loadMore"
  >;
  /** ‹ or › chose the card of this row. */
  onStep: (id: string) => void;
  /** Another Edition of the same card was picked; stepping still starts from the row that was opened. */
  onPick: (id: string) => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  /** The signed-in collector's own Collection: copies and Locations show only with it. */
  collection?: CollectionReader;
  revision: number;
  /** After the card's facts: what the page lets the collector do with the shown Edition. */
  actions?: ReactNode;
  footer?: ReactNode;
  /** The notice for a read refused because nobody is signed in. */
  signedOut?: ReactNode;
};

/**
 * The Riftbound card popup (#947), the same in the Catalog and a deck builder's Library: Pokémon's card popup with
 * Riftbound's facts. A fact nobody knows is left out.
 */
export function CardDetailsPopup({
  open,
  id,
  card,
  edition,
  failure,
  retry,
  rows,
  total,
  listing: { canLoad, unfinished, failedMore, loadMore },
  onStep,
  onPick,
  onClose,
  returnFocus,
  collection,
  revision,
  actions,
  footer,
  signedOut,
}: Props) {
  // The row the card was opened at. A pick moves `id` alone, so ‹ N / M › and the art column stay with that row.
  const [at, setAt] = useState({ row: id, id });
  if (at.id !== id) setAt({ row: id, id });
  const index = rows.findIndex((e) => e.id === at.row);
  function step(row: string) {
    // The next row may be the Edition already picked: `id` stays as it is then, and only the row moves.
    setAt({ row, id: row });
    onStep(row);
  }
  const lastLoaded = index === rows.length - 1;
  // › on the last loaded card steps once the next ones arrive, unless ‹ or a pick has moved on from it by then.
  const [waitingAt, setWaitingAt] = useState<string | null>(null);
  const waiting = waitingAt === at.row;
  const near = open && index >= 0 && index >= rows.length - STEP_AHEAD;
  useEffect(() => {
    if (near && canLoad) loadMore();
  }, [near, canLoad, loadMore]);
  useEffect(() => {
    if (!waiting) return setWaitingAt(null);
    if (open && index >= 0 && !lastLoaded) step(rows[index + 1].id);
    if (!open || index < 0 || !lastLoaded || !unfinished || failedMore)
      setWaitingAt(null);
  }, [waiting, open, index, lastLoaded, unfinished, failedMore]);
  const name = edition?.name ?? "Card Details";
  return (
    <CardPopup
      open={open}
      title={name}
      onClose={onClose}
      returnFocus={returnFocus}
      cardKey={`riftbound:${at.row}`}
      position={index >= 0 ? { index, total } : null}
      canPrevious={index > 0}
      canNext={
        index >= 0 && !waiting && (!lastLoaded || (unfinished && !failedMore))
      }
      onPrevious={() => step(rows[index - 1].id)}
      onNext={() =>
        lastLoaded ? setWaitingAt(at.row) : step(rows[index + 1].id)
      }
      announcement={
        index >= 0 ? `Card ${index + 1} of ${total}: ${rows[index].name}` : ""
      }
      footer={edition ? footer : undefined}
      art={
        edition ? (
          <CardArt
            url={edition.art}
            name={edition.name}
            landscape={edition.orientation === "landscape"}
          />
        ) : null
      }
    >
      {failure === "denied" && signedOut ? (
        signedOut
      ) : failure ? (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="m-0">Card details couldn't be loaded.</p>
          <Button onClick={retry}>Retry</Button>
        </div>
      ) : card === undefined ? (
        <p role="status" className="m-0">
          Loading card details…
        </p>
      ) : !card || !edition ? (
        <p role="status" className="m-0">
          This Edition isn't available.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <p className="m-0">
              {edition.set.name}
              {edition.set.code && ` (${edition.set.code})`} · {edition.number}
            </p>
            <p className={META}>
              {[edition.finish, edition.rarity].filter(Boolean).join(" · ")}
            </p>
          </div>
          <Facts edition={edition} might={card.might} />
          {card.rulesText.length > 0 && <Rules text={card.rulesText} />}
          <Legality standing={edition.standing} />
          {actions}
          <Editions
            key={at.row}
            card={card}
            edition={edition}
            opened={at.row}
            showOwned={!!collection}
            onPick={(next) => {
              setWaitingAt(null);
              setAt({ row: at.row, id: next });
              onPick(next);
            }}
          />
          {collection && (
            <Copies
              collection={collection}
              editionId={edition.id}
              revision={revision}
            />
          )}
        </>
      )}
    </CardPopup>
  );
}

/** What the card is and costs, by the names the Catalog's filters use. */
function Facts({
  edition,
  might,
}: {
  edition: CardEdition;
  might: number | null;
}) {
  const facts = [
    ["Domain", edition.domains.join(", ")],
    ["Card Type", edition.types.join(", ")],
    ["Energy Cost", edition.energy],
    ["Power Cost", edition.power],
    ["Might", might],
  ].filter(([, value]) => value !== null && value !== "");
  if (!facts.length) return null;
  return (
    <dl className="m-0 flex flex-wrap gap-x-5 gap-y-2">
      {facts.map(([label, value]) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className={HEADING}>{label}</dt>
          <dd className="m-0 tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const FORMATS = [{ value: "standard", label: "Standard" }] as const;

/** The shown Edition's standing, and why it isn't legal, such as the day a ban began. */
function Legality({ standing }: { standing: CardStandings }) {
  const headingId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <h3 id={headingId} className={HEADING}>
        Legality
      </h3>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <FormatStandings
          formats={FORMATS}
          standing={standing}
          labelledBy={headingId}
        />
        {standing.standard.reasons.map((reason) => (
          <p key={reason} className={META}>
            {reason}
          </p>
        ))}
      </div>
    </div>
  );
}

/** The rules text, with each keyword the card prints in a box, `[TANK]` in the text, in bold instead of brackets. */
function Rules({ text }: { text: readonly string[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className={HEADING}>Rules Text</h3>
      {text.map((paragraph, index) => (
        <p key={index} className="m-0 wrap-anywhere">
          {paragraph.split(/\[([^[\]]+)\]/).map((part, i) =>
            i % 2 ? (
              <strong key={i} className="font-semibold">
                {part}
              </strong>
            ) : (
              <Fragment key={i}>{part}</Fragment>
            )
          )}
        </p>
      ))}
    </div>
  );
}

/** The card's Editions. One with many opens with some of them, and lists the rest when asked. */
function Editions({
  card,
  edition,
  opened,
  showOwned,
  onPick,
}: {
  card: CardDetail;
  edition: CardEdition;
  opened: string;
  showOwned: boolean;
  onPick: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const first = firstEditions(card.editions, [opened, edition.id]);
  return (
    <EditionPicker
      editions={(all ? card.editions : first).map((e) => ({
        id: e.id,
        label: versionLabel(e),
        place: place(e),
        owned: showOwned ? BigInt(e.owned) : undefined,
        extra: (
          <span className={`${TILE_PRICE} min-w-0 tabular-nums`}>
            <EditionPrice editionId={e.id} />
          </span>
        ),
      }))}
      selectedId={edition.id}
      onSelect={onPick}
    >
      {first.length < card.editions.length && (
        <Button
          variant="quiet"
          className="self-start"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all
            ? "Show Fewer Editions"
            : `Show All ${card.editions.length} Editions`}
        </Button>
      )}
    </EditionPicker>
  );
}

/** Where the signed-in collector's copies of the shown Edition are. */
function Copies({
  collection,
  editionId,
  revision,
}: {
  collection: CollectionReader;
  editionId: string;
  revision: number;
}) {
  const holdings = useRead(
    JSON.stringify(["riftbound", collection.owner, "card-copies", editionId]),
    useCallback(
      (signal) => collection.holdings(editionId, signal),
      // `revision` isn't read here: a new revision counts the copies again.
      [collection, editionId, revision]
    )
  );
  const tree = useRead(
    JSON.stringify(["riftbound", collection.owner, "card-locations"]),
    useCallback(
      (signal) => collection.locations(signal),
      // `revision` isn't read here: a new revision reads the Locations again.
      [collection, revision]
    )
  );
  const index = useMemo(
    () => indexLocations(tree.value?.nodes ?? []),
    [tree.value]
  );
  const where: CopiesByLocation =
    holdings.failed || tree.failed
      ? { state: "failed" }
      : !holdings.value || !tree.value
        ? { state: "loading" }
        : {
            state: "ready",
            places: holdings.value.map((row) => ({
              id: row.locationId,
              quantity: BigInt(row.quantity),
              path: index.path(row.locationId),
            })),
          };
  return <WhereCopiesAre where={where} />;
}
