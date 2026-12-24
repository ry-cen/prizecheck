import React, { useEffect, useState } from "react";
import {
  getEditionDistribution,
  type CardCategory,
  type TrainerType,
} from "../collection_generated";
import { EditionPrice } from "../EditionPrice";
import type { HoldingView } from "../../../holdings_generated";
import { metadataReportHref } from "../metadataReportLink";
import { Button } from "../../../ui/Button";
import { Dialog } from "../../../ui/Dialog";
import { useLargeArt } from "../../../ui/largeArt";
import { ScrollArea } from "../../../ui/ScrollArea";
import { variantLabel } from "../variantLabel";
import { plural } from "../../../workspace/galleryModel";
import {
  CATEGORY_LABELS,
  TRAINER_TYPE_LABELS,
  tileLabel,
  tileTitle,
  type GalleryHolding,
} from "./collectionModel";
import { PileCopies } from "../../../workspace/PileCopies";
import type {
  Inspected,
  SelectionState,
} from "../../../workspace/useSelection";

/** Range and marquee selection can change focus rapidly; debounce distribution reads. */
const TOTAL_DELAY_MS = 150;

/** One Storage Leaf (or Deck) holding copies of the inspected Edition. */
export type LeafCopies = {
  locationId: string;
  locationName: string;
  quantity: number;
};

type DetailsProps = {
  card: Inspected<GalleryHolding>;
  /** Full path such as "Shelf / Binder 2", or undefined when the tree doesn't know the Location. */
  locationPath: (id: string) => string | undefined;
  /** The gallery listing's owner revision; a new revision re-reads the copies owned. */
  ownerRevision: number | null;
  /** Each Edition's Leaves already read ("<revision>:<edition>"), kept by the Workspace so they outlive
   * the details panel's mounts. */
  ownedTotals: Map<string, LeafCopies[]>;
  /** The phone sheet: the Dialog's title already names the card, and the art is narrower. */
  sheet?: boolean;
  /** Move… and Remove… for the desktop aside, shown under the card's facts. The phone sheet draws its own
   * above the details. */
  actions?: React.ReactNode;
};

/** Card kind, Trainer Type and elemental type from the effective card attributes, for example
 * "Pokémon · Fire", "Pokémon · Psychic · Water" or "Trainer · Supporter". The Holding listing returns
 * them as `category`, `trainer_type` and `elemental_types` (tickets 104 and 170); the line is omitted
 * when the catalog knows none of them. */
export function cardKindLine(holding: HoldingView): string | null {
  const { category, trainer_type, elemental_types } = holding as HoldingView & {
    category?: string | null;
    trainer_type?: string | null;
    elemental_types?: readonly string[] | null;
  };
  const label = category
    ? (CATEGORY_LABELS[category as CardCategory] ?? category)
    : null;
  const trainerType = trainer_type
    ? (TRAINER_TYPE_LABELS[trainer_type as TrainerType] ?? trainer_type)
    : null;
  const parts = [label, trainerType, ...(elemental_types ?? [])].filter(
    (part): part is string => !!part
  );
  return parts.length ? parts.join(" · ") : null;
}

type Owned =
  | { state: "loading" }
  | { state: "ready"; leaves: LeafCopies[] }
  | { state: "failed" };

/** Where the Edition's copies are, across every Location: the per-Edition distribution read (one row per
 * Holding, Decks included). The gallery may show one Location only, so this read is separate. Rows are
 * cached per owner revision in the Workspace's map; with no owner revision yet, nothing is read from or
 * written to the cache. */
function useOwnedCopies(
  editionId: string,
  ownerRevision: number | null,
  cache: Map<string, LeafCopies[]>
): Owned {
  const key = `${ownerRevision ?? ""}:${editionId}`;
  const cached = ownerRevision === null ? undefined : cache.get(key);
  const [owned, setOwned] = useState<{ key: string; value: Owned }>({
    key: "",
    value: { state: "loading" },
  });
  useEffect(() => {
    if (ownerRevision !== null && cache.has(key)) return;
    setOwned({ key, value: { state: "loading" } });
    let live = true;
    const timer = window.setTimeout(() => {
      getEditionDistribution(editionId)
        .then((distribution) => {
          const leaves = distribution.holdings.map((holding) => ({
            locationId: holding.location_id,
            locationName: holding.location_name,
            quantity: Number(holding.quantity) || 0,
          }));
          if (ownerRevision !== null) cache.set(key, leaves);
          if (live) setOwned({ key, value: { state: "ready", leaves } });
        })
        .catch(() => {
          if (live) setOwned({ key, value: { state: "failed" } });
        });
    }, TOTAL_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, editionId, ownerRevision, cache]);
  if (cached !== undefined) return { state: "ready", leaves: cached };
  return owned.key === key ? owned.value : { state: "loading" };
}

/** Location paths in the order the tree lists them: natural, case-insensitive ("Binder 2" before
 * "Binder 10"). */
const byPath = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const counts = new Intl.NumberFormat("en-US");

// The details space their lines with padding (m-0 clears any margin, written before Preflight came on in #184).
// The price section is inset by px-1 and the panel ends with pb-1 so the report link's focus ring isn't
// clipped by the panel's scroll box.
const META = "text-meta text-text-muted tabular-nums";
const SECTION = "mt-4 border-t border-border pt-4";
// The inspected Edition's price: the existing EditionPrice component in the inspector's colours, the amount
// in the accent. EditionPrice has no stylesheet of its own (#184), so these are its only rules here.
const PRICE =
  "[&_.edition-price]:block [&_.edition-price]:text-text-muted [&_.edition-price[data-price-status=checking]]:italic [&_.edition-price_strong]:text-body [&_.edition-price_strong]:font-semibold [&_.edition-price_strong]:text-accent";

/** The inspected card's facts: set, number and Variant, category and type, its Location, copies there,
 * copies owned and each Storage Leaf that holds them (#164), then its price. */
export function CardDetails({
  card,
  locationPath,
  ownerRevision,
  ownedTotals,
  sheet = false,
  actions,
}: DetailsProps) {
  const { holding } = card.holding;
  const owned = useOwnedCopies(holding.edition_id, ownerRevision, ownedTotals);
  const kind = cardKindLine(holding);
  const copiesOwned =
    owned.state === "ready"
      ? owned.leaves.reduce((sum, leaf) => sum + leaf.quantity, 0)
      : 0;
  const leaves =
    owned.state === "ready"
      ? owned.leaves
          .map((leaf) => ({
            ...leaf,
            path: locationPath(leaf.locationId) ?? leaf.locationName,
          }))
          .sort(
            (a, b) =>
              byPath.compare(a.path, b.path) ||
              a.locationId.localeCompare(b.locationId)
          )
      : [];
  return (
    <div className="text-body">
      <DetailsArt holding={holding} narrow={sheet} />
      {!sheet && (
        <h2 className="m-0 pt-4 text-heading font-[550] wrap-anywhere">
          {holding.printing_name}
        </h2>
      )}
      <p className={`m-0 ${sheet ? "pt-4" : "pt-1"} ${META}`}>
        {holding.set_code} · {holding.collector_number}
      </p>
      <dl className="m-0 flex gap-2 pt-1 text-meta text-text-muted">
        <dt className="text-text-subtle">Variant</dt>
        <dd className="m-0 min-w-0 wrap-anywhere">
          {variantLabel(holding.descriptor)}
        </dd>
      </dl>
      {kind && <p className={`m-0 pt-1 ${META}`}>{kind}</p>}
      {actions && <div className="flex flex-wrap gap-2 pt-3">{actions}</div>}
      <div className={`${SECTION} text-meta wrap-anywhere`}>
        <p className="m-0">
          {locationPath(holding.location_id) ?? holding.location_name}
        </p>
        <p className="m-0 pt-1 text-text-subtle tabular-nums">
          {card.holding.borrowed
            ? `${card.holding.copies} borrowed from ${card.holding.borrowed.lender}`
            : `${plural(card.holding.copies, "copy", "copies")} here`}
        </p>
        <p className="m-0 pt-1 text-text-subtle tabular-nums">
          {owned.state === "ready"
            ? `${plural(copiesOwned, "copy", "copies")} owned`
            : owned.state === "failed"
              ? "Copies owned unavailable"
              : "Counting copies owned…"}
        </p>
        {leaves.length > 0 && (
          <ul
            aria-label="Copies by location"
            className="m-0 flex list-none flex-col gap-0.5 p-0 pt-1 tabular-nums"
          >
            {leaves.map((leaf) => (
              <li key={leaf.locationId} className="text-text-muted">
                <span className="font-semibold text-text">
                  {counts.format(leaf.quantity)}
                </span>{" "}
                in {leaf.path}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div
        className={`${SECTION} ${PRICE} flex flex-col items-start gap-2 px-1 text-meta tabular-nums wrap-anywhere`}
      >
        <InspectorPrice
          key={holding.edition_id}
          editionId={holding.edition_id}
        />
        <a
          className="inline-flex min-h-(--target-pointer) items-center text-accent underline underline-offset-2 hover:text-accent-strong phone:min-h-tap"
          href={metadataReportHref(holding.printing_id, holding.edition_id)}
        >
          Report Card Details
        </a>
      </div>
    </div>
  );
}

/** Selected prices use the shared session cache immediately. */
function InspectorPrice({ editionId }: { editionId: string }) {
  return <EditionPrice editionId={editionId} />;
}

function DetailsArt({
  holding,
  narrow,
}: {
  holding: HoldingView;
  narrow: boolean;
}) {
  const art = useLargeArt(holding.image_url);
  return (
    <span
      className={`block aspect-(--tile-aspect) overflow-hidden rounded-card bg-[linear-gradient(135deg,var(--color-art-start),var(--color-art-end))] shadow-[0_var(--space-1)_var(--space-3)_var(--color-shadow)] ${narrow ? "mx-auto w-1/2" : "w-full"}`}
      aria-hidden="true"
    >
      {art.waiting ? null : art.src ? (
        <img
          key={art.src}
          src={art.src}
          alt=""
          decoding="async"
          draggable={false}
          onError={art.onError}
          className="block size-full object-cover"
        />
      ) : (
        <span className="box-border flex h-full items-center justify-center p-3 text-center font-semibold text-text-muted wrap-anywhere">
          {holding.printing_name}
        </span>
      )}
    </span>
  );
}

type CardActionProps = {
  card: Inspected<GalleryHolding>;
  onMove: (opener: HTMLButtonElement) => void;
  onRemove: (opener: HTMLButtonElement) => void;
  disabled?: boolean;
};

/** Move… and Remove… for the copy shown: the same buttons, labels and order in the phone sheet and the
 * desktop aside. A Borrowed Copy can be moved but not removed. */
function CardActions({ card, onMove, onRemove, disabled }: CardActionProps) {
  return (
    <>
      <Button
        disabled={disabled}
        onClick={(event) => onMove(event.currentTarget)}
      >
        Move…
      </Button>
      {!card.holding.borrowed && (
        <Button
          disabled={disabled}
          onClick={(event) => onRemove(event.currentTarget)}
        >
          Remove…
        </Button>
      )}
    </>
  );
}

type InspectorProps = Omit<DetailsProps, "card" | "sheet" | "actions"> & {
  card: Inspected<GalleryHolding> | null;
  /** Move… and Remove… open the same dialogs the phone sheet's do, for the copy shown here. */
  onMove: (opener: HTMLButtonElement) => void;
  onRemove: (opener: HTMLButtonElement) => void;
  actionsDisabled?: boolean;
  /** More than one copy is selected: the selection bar is the one place to act on a selection, so the aside
   * shows the card's details without Move… or Remove…. */
  actionsHidden?: boolean;
};

/** The desktop inspector column. Its space is reserved; while nothing is selected it holds a quiet
 * card-shaped outline that says what goes there, so the column doesn't read as a gap.
 * It stays in view while the gallery scrolls, below the app shell's sticky header; when its content is
 * taller than the window (an Edition in many Leaves), it scrolls inside itself so nothing is cut off. */
export function Inspector({
  card,
  onMove,
  onRemove,
  actionsDisabled,
  actionsHidden,
  ...rest
}: InspectorProps) {
  return (
    <aside
      className="sticky top-[calc(var(--space-4)+var(--layout-sticky-top))] mt-6 box-border flex max-h-[calc(100dvh-var(--space-4)-var(--layout-sticky-top))] min-w-0 flex-col self-start phone:hidden"
      aria-label="Card details"
    >
      {/* The aside keeps the sticky position and the height cap; the ScrollArea inside scrolls. */}
      <ScrollArea
        className="flex-1"
        viewportClassName="overscroll-contain pb-1"
      >
        {card ? (
          <CardDetails
            card={card}
            {...rest}
            actions={
              actionsHidden ? undefined : (
                <CardActions
                  card={card}
                  onMove={onMove}
                  onRemove={onRemove}
                  disabled={actionsDisabled}
                />
              )
            }
          />
        ) : (
          <p className="m-0 box-border flex aspect-(--tile-aspect) w-full items-center justify-center rounded-card border border-dashed border-border p-6 text-center text-meta text-text-subtle">
            Select a card to see its details.
          </p>
        )}
      </ScrollArea>
    </aside>
  );
}

type SheetProps = Omit<DetailsProps, "sheet" | "actions"> & {
  onClose: () => void;
  notice?: string;
  /** In Piles: the page's selection and its setter, so the sheet offers the pile's copies to choose from. */
  copies?: Pick<SelectionState<GalleryHolding>, "selected" | "setCopies">;
  onMove: (opener: HTMLButtonElement) => void;
  onRemove: (opener: HTMLButtonElement) => void;
  actionsDisabled?: boolean;
};

/** The details sheet, on a phone and for a pile at every width: the kit Dialog, a bottom sheet on a phone (#164). Escape, Close or a tap on
 * the dimmed page closes it, Tab stays inside, and focus returns to the tile or button that opened it.
 * The card's name is the sheet's title. */
export function DetailsSheet({
  onClose,
  notice,
  copies,
  onMove,
  onRemove,
  actionsDisabled,
  ...rest
}: SheetProps) {
  const entry = rest.card.holding;
  const { holding, borrowed } = entry;
  const path = rest.locationPath(holding.location_id) ?? holding.location_name;
  return (
    <Dialog
      open
      onClose={onClose}
      title={holding.printing_name}
      closeLabel="Close details"
      // A pile's copies sit above details that load after the sheet opens: keep them still.
      size={copies ? "steady" : undefined}
    >
      {notice && <p role="status">{notice}</p>}
      <div className={copies ? "mb-6" : "mb-4 flex flex-wrap gap-2"}>
        {copies ? (
          <PileCopies
            key={entry.key}
            holding={entry}
            quantity={String(entry.copies)}
            selected={copies.selected}
            onSelect={copies.setCopies}
            tile={(ordinal) => ({
              label: tileLabel(holding, ordinal, path, borrowed?.lender),
              title: tileTitle(holding, ordinal, path, borrowed?.lender),
              name: holding.printing_name,
              setName: holding.set_name,
              collectorNumber: holding.collector_number,
              variant: variantLabel(holding.descriptor),
              imageUrl: holding.image_url,
            })}
            onMove={onMove}
            onRemove={borrowed ? undefined : onRemove}
            disabled={actionsDisabled}
          />
        ) : (
          <CardActions
            card={rest.card}
            onMove={onMove}
            onRemove={onRemove}
            disabled={actionsDisabled}
          />
        )}
      </div>
      <CardDetails sheet {...rest} />
    </Dialog>
  );
}
