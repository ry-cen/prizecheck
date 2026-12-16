import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import type {
  BrowseEdition,
  EditionStandings,
} from "../catalog_browse_generated";
import { EditionPrice } from "../EditionPrice";
import { MetadataReport } from "../MetadataReport";
import { MissingCardReports } from "../MissingCardReports";
import { useShownToastId } from "../../../ui/Toast";
import { ChevronDown } from "lucide-react";
import { Icon } from "../../../ui/Icon";
import { Menu } from "../../../ui/Menu";
import { Button } from "../../../ui/Button";
import { CardArt, CardPopup } from "../../../ui/CardPopup";
import { FormatStandings } from "./FormatStandings";
import { Pill } from "../../../ui/Pill";
import { Select } from "../../../ui/Select";
import {
  AskControl,
  copyCap,
  copyCard,
  useBorrowDrafts,
  type DraftFriend,
  type ReviewOptions,
} from "../loans/BorrowDrafts";
import { lendableText } from "../social/friendCards";
import { FriendsWhoHaveThis } from "../social/FriendsWhoHaveThis";
import { AskToTrade } from "../trades/AskToTrade";
import { Stepper } from "../../../ui/Stepper";
import { variantLabel } from "../variantLabel";
import { TILE_PRICE } from "../workspace/Gallery";
import { OLD_BUTTONS, OLD_FIELDS, OLD_TEXT } from "../workspace/legacyContent";
import type { AddCommand } from "../../../catalog/cardActions";
import { addToCollection } from "./pokemonAdd";
import {
  addedText,
  addFailed,
  addMayHaveCompletedFor,
  copies,
  earlierAddFinishedFor,
  MAX_ADD,
} from "../../../catalog/catalogText";
import {
  useCardDetails,
  useCopiesWhere,
  type PopupEdition,
} from "./useCardDetails";
import type { AddedCards, InlineUndo } from "./useAddToast";
import { usePlaces, type Place, type Places } from "./usePlaces";

/** A report flow opened from the footer's Report a Problem menu: a metadata report preset to an Edition (null: the
 * Printing's metadata), or a missing-Edition report. */
export type CardReport =
  { kind: "metadata"; editionId: string | null } | { kind: "missing" };

/** What the popup shows: a Printing, the Edition to select first, the gallery row it was opened from (null from the
 * inspector's report link), and a report flow to open at once (the link). */
export type CardRequest = {
  printingId: string;
  editionId: string | null;
  row: BrowseEdition | null;
  report: CardReport | null;
};

/** Collection keeps this feedback across popup close and card steps. */
export type AddFeedbackRenderer = (
  onUndone: () => void,
  focusAfterUndo: () => void
) => ReactNode;

type Props = {
  request: CardRequest | null;
  onClose: () => void;
  /** The Edition now shown, once the card's details are ready and it differs from the last one reported (or from
   * the request's own Edition): a pick, or the fallback from a missing or unknown Edition. */
  onEditionShown?: (editionId: string) => void;
  /** "‹ N / M ›" (index from 0), or null for a card opened on its own. */
  position: { index: number; total: number } | null;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  /** The Add row's pending command for an Edition (an add that may have completed), kept by the gallery so closing or
   * stepping away and pressing Add again still resends it under its own key (#196). */
  pendingFor: (editionId: string) => { current: AddCommand | null };
  /** The Add row's Location (null: Unsorted, else the first), and a new choice in it. The gallery keeps it from card to
   * card, and sets it to the add bar's Location when the popup opens while the bar shows (#175, #775). */
  location: string | null;
  onLocation: (id: string) => void;
  /** A Location the Add row offers besides the Storage Leaves: the add bar's Location when that is a Deck (Collection's Add
   * cards on an open Deck). */
  alsoOffer: Place | null;
  /** A batch add from the Add row succeeded: the gallery shows the new count on the tile, knows the owner revision
   * moved by itself, and shows the Undo toast. It resolves to that toast's Undo, which the Add row offers beside its
   * own line while the popup covers the toast (null: none). */
  onAdded: (added: AddedCards) => Promise<InlineUndo | null>;
  /** Catalog keeps a failure reachable when its Add row closed during the request. */
  onAddFailed?: (message: string) => void;
  renderAddFeedback?: AddFeedbackRenderer;
  /** A Borrow Request reviewed from this popup was sent, so the popup closed for the composer: the card to open again.
   * Returns true when it did. The popup then puts focus back on that lender's control and says the request was sent. */
  onReopen?: (request: CardRequest) => boolean;
  returnFocus?: RefObject<HTMLElement | null>;
};

/** Where a Borrow Request sent from this popup's Review brings the collector back to: the card to show, the lender
 * row to put focus on, and what to say. `focused` is set once that row has had its turn. */
type Comeback = {
  key: string;
  friendId: string;
  editionId: string;
  message: string;
  focused: boolean;
  /** The confirmation has been put on screen once; it is not put back after the collector clears it. */
  said: boolean;
};

const HEADING = "m-0 text-meta font-semibold text-text-muted";
const META = "m-0 text-meta text-text-muted";
const ROW = "flex flex-wrap items-center gap-2";
const ROW_LABEL =
  "w-20 shrink-0 text-meta font-semibold text-text-muted phone:w-full";
const EDITION =
  "box-border m-0 flex min-h-control w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-control border border-solid border-border-strong bg-surface-raised px-2 py-1 text-left font-sans text-meta text-text enabled:hover:border-control-outline aria-pressed:border-accent-border aria-pressed:bg-surface-selected phone:min-h-control-phone";
const REPORT_TRIGGER =
  "box-border m-0 -ml-2 inline-flex h-control cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent px-2 font-sans text-meta font-medium text-text-muted hover:bg-surface-raised hover:text-text aria-expanded:bg-surface-selected aria-expanded:text-accent-strong phone:h-control-phone";
// The old report forms (MetadataReport, MissingCardReports) keep their markup inside the kit dialog (#166, #173).
const LEGACY = `flex flex-col gap-3 pt-3 text-body ${OLD_BUTTONS} ${OLD_FIELDS} ${OLD_TEXT} [&_h2]:text-[length:1.5em] [&_h2]:font-bold [&_h3]:text-[length:1.17em] [&_h3]:font-bold [&_h4]:font-bold [&_label]:flex [&_label]:flex-col [&_label]:gap-1 [&_label]:text-meta [&_label]:text-text-muted [&_textarea]:box-border [&_textarea]:rounded-control [&_textarea]:border [&_textarea]:border-solid [&_textarea]:border-control-outline [&_textarea]:bg-bg [&_textarea]:p-2 [&_textarea]:font-sans [&_textarea]:text-control [&_textarea]:text-text [&_form]:flex [&_form]:flex-col [&_form]:gap-3 [&_ul]:m-0 [&_ul]:list-none [&_ul]:p-0`;

const byPath = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/** Per card: the Edition picked and the report flow open. A step or a new card starts again from the request. */
type CardState = {
  key: string;
  selectedId: string | null;
  report: CardReport | null;
};

/**
 * Catalog's card popup (#174, spec "Catalog": CardPopup (Browse)). It answers everything about one Card Printing: the
 * art and its note; set name, code and number; regulation mark; the Card Identity when it differs from the name; the
 * owner-reviewed note on a manual record; a legality Pill per Format with a summary of unknown standings; the Editions as a picker, each with its
 * Variant, copies owned and price, and Owner reviewed and Unavailable badges; where the picked Edition's copies are;
 * "Friends who have this" (#251, FriendsWhoHaveThis); "Friends with this on their Trade List" with Ask to trade
 * (Trading #276, AskToTrade); the Add row (Collection | Location | − N + | Add N); and a quiet footer whose Report a
 * Problem menu (#897) opens today's report flows.
 */
export function CatalogCardPopup({
  request,
  onClose,
  position,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  pendingFor,
  location,
  onLocation,
  alsoOffer,
  onAdded,
  onAddFailed,
  renderAddFeedback,
  returnFocus,
  onEditionShown,
  onReopen,
}: Props) {
  const open = request !== null;
  // The popup outlives its keyed AddRows, so delayed failures follow the currently open modal.
  const [lateFailure, setLateFailure] = useState("");
  if (!open && lateFailure) setLateFailure("");
  const failureOwner = useRef({ open, onAddFailed });
  failureOwner.current = { open, onAddFailed };
  function reportLateFailure(message: string) {
    if (failureOwner.current.open) setLateFailure(message);
    else failureOwner.current.onAddFailed?.(message);
  }

  const { details, reload } = useCardDetails(request?.printingId ?? null);
  const places = usePlaces(open);
  const cardKey = request
    ? `${request.printingId}:${request.editionId ?? ""}`
    : "";
  const [card, setCard] = useState<CardState>({
    key: "",
    selectedId: null,
    report: null,
  });
  const comeback = useRef<Comeback | null>(null);
  const [sentNote, setSentNote] = useState("");
  const focusReport = useRef(false);
  const reported = useRef<string | null>(request?.editionId ?? null);
  if (card.key !== cardKey) {
    // A new card: start from the request (React's "adjusting state when a prop changes").
    focusReport.current = request?.report != null;
    reported.current = request?.editionId ?? null;
    setCard({
      key: cardKey,
      selectedId: request?.editionId ?? null,
      report: request?.report ?? null,
    });
  }
  const [whereVersion, setWhereVersion] = useState(0);
  const reportRef = useRef<HTMLDivElement>(null);
  const reportActions = useRef<HTMLDivElement>(null);

  const ready = details.state === "ready" ? details : null;
  const sentNoteRef = useRef<HTMLParagraphElement>(null);
  // A card opened again by a send says so once, in a line that is on screen empty first (the lender rows' own block),
  // so it is announced when its words arrive. It goes with the card, and with the collector's next click in it.
  useEffect(() => {
    const back = comeback.current;
    if (!open || (back && back.key !== cardKey)) {
      comeback.current = null;
      setSentNote("");
      return;
    }
    if (back && !back.said && ready) {
      back.said = true;
      setSentNote(back.message);
    }
  }, [open, cardKey, ready !== null]);
  useEffect(() => {
    if (!sentNote) return;
    const clear = (event: Event) => {
      const dialog = sentNoteRef.current?.closest("dialog");
      if (event.target instanceof Node && dialog?.contains(event.target))
        setSentNote("");
    };
    // Capturing: a press that replaces its own control (Ask turning into a stepper) has left the dialog by the time a
    // bubbling listener runs.
    document.addEventListener("click", clear, true);
    return () => document.removeEventListener("click", clear, true);
  }, [sentNote]);
  // Without the browse read, the gallery row still knows its own Edition's copies; the others read "unknown".
  const editions = (ready?.editions ?? []).map((edition) =>
    ready?.browse !== "ok" &&
    edition.active &&
    request?.row?.edition_id === edition.id
      ? { ...edition, owned: request.row.owned }
      : edition
  );
  const selected =
    editions.find((edition) => edition.id === card.selectedId) ??
    editions.find((edition) => edition.active) ??
    editions[0] ??
    null;
  const shownId = selected?.id ?? null;
  const shownCallback = useRef(onEditionShown);
  shownCallback.current = onEditionShown;
  useEffect(() => {
    if (!ready || shownId === null || shownId === reported.current) return;
    reported.current = shownId;
    shownCallback.current?.(shownId);
  }, [cardKey, shownId, ready !== null]);
  const where = useCopiesWhere(selected?.id ?? null, whereVersion);
  const row = ready?.rows[0] ?? request?.row ?? null;
  const name = ready?.printing.name ?? request?.row?.name ?? "Card Details";
  const artUrl = ready
    ? (selected?.imageUrl ?? null)
    : (request?.row?.image_url ?? null);

  // A report flow takes focus once its form is on screen, so it is in view and keyboard-ready.
  useEffect(() => {
    if (!focusReport.current || !card.report || !ready) return;
    focusReport.current = false;
    reportRef.current
      ?.querySelector<HTMLElement>("select, input, textarea")
      ?.focus();
  }, [card.report, ready]);

  // Choosing the report already open keeps what was typed and moves focus back into it.
  function openReport(next: CardReport) {
    focusReport.current = true;
    setCard({ ...card, report: next });
  }

  // The menu trigger is where the collector came from, so closing the form puts them back on it.
  function closeReport() {
    reportActions.current
      ?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
      ?.focus();
    setCard({ ...card, report: null });
  }

  const announcement =
    position && request
      ? `Card ${(position.index + 1).toLocaleString()} of ${position.total.toLocaleString()}: ${name}`
      : "";
  const report = card.report;
  const reportEditionId =
    report?.kind === "metadata" &&
    editions.some((edition) => edition.id === report.editionId)
      ? report.editionId
      : null;

  return (
    <CardPopup
      open={open}
      onClose={onClose}
      title={name}
      position={position}
      canPrevious={canPrevious}
      canNext={canNext}
      onPrevious={onPrevious}
      onNext={onNext}
      cardKey={cardKey}
      announcement={announcement}
      returnFocus={returnFocus}
      art={<CardArt url={artUrl} name={name} />}
      footer={
        ready && (
          <>
            <div
              ref={reportActions}
              className="flex flex-wrap items-center gap-2"
            >
              <Menu
                label="Report a Problem"
                align="start"
                triggerClassName={REPORT_TRIGGER}
                trigger={
                  <>
                    Report a Problem
                    <Icon icon={ChevronDown} />
                  </>
                }
                items={[
                  {
                    label: "This Edition",
                    onSelect: () =>
                      openReport({
                        kind: "metadata",
                        editionId: selected?.id ?? null,
                      }),
                  },
                  {
                    label: "Printing Details",
                    onSelect: () =>
                      openReport({ kind: "metadata", editionId: null }),
                  },
                  {
                    label: "A Missing Edition",
                    onSelect: () => openReport({ kind: "missing" }),
                  },
                ]}
              />
              {report && (
                <Button variant="quiet" onClick={closeReport}>
                  Close Report
                </Button>
              )}
            </div>
            {report && (
              <div ref={reportRef} className={LEGACY}>
                {report.kind === "missing" ? (
                  <MissingCardReports printingId={ready.printing.id} />
                ) : (
                  <MetadataReport
                    key={reportEditionId ? "edition" : "printing"}
                    printingId={ready.printing.id}
                    printingName={ready.printing.name}
                    editions={ready.printing.editions.map((edition) => ({
                      id: edition.id,
                      label: variantLabel(edition.descriptor),
                    }))}
                    initialEditionId={reportEditionId}
                  />
                )}
              </div>
            )}
          </>
        )
      }
    >
      {details.state === "failed" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 text-body text-danger"
        >
          <p className="m-0">Card details are unavailable. Please retry.</p>
          <Button onClick={reload}>Retry</Button>
        </div>
      ) : !ready ? (
        open ? (
          <p role="status" className="m-0 text-body text-text-muted">
            Loading card details…
          </p>
        ) : null
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <p className="m-0">
              {ready.printing.set_name} (
              {row?.set_code ?? ready.printing.set_id}) · #
              {ready.printing.collector_number}
            </p>
            {row?.regulation_mark && (
              <p className={META}>Regulation Mark {row.regulation_mark}</p>
            )}
            {ready.printing.identity_name !== ready.printing.name && (
              <p className={META}>
                Card Identity: {ready.printing.identity_name}
              </p>
            )}
            {ready.printing.source !== "tcgdex" && (
              <p className={META}>
                Owner reviewed manual record
                {ready.printing.evidence_url && (
                  <>
                    {" · "}
                    <a
                      href={ready.printing.evidence_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open Reviewed Evidence
                    </a>
                  </>
                )}
              </p>
            )}
          </div>
          {selected && (
            <AddRows
              key={cardKey}
              cardName={name}
              pendingFor={pendingFor}
              edition={selected}
              places={places}
              alsoOffer={alsoOffer}
              location={location}
              onLocation={onLocation}
              onAdded={(added) => {
                const undo = onAdded(added);
                reload();
                setWhereVersion((value) => value + 1);
                return undo;
              }}
              onAddFailed={onAddFailed ? reportLateFailure : undefined}
              onAddStarted={onAddFailed ? () => setLateFailure("") : undefined}
              renderAddFeedback={renderAddFeedback}
              onUndone={() => {
                reload();
                setWhereVersion((value) => value + 1);
              }}
            />
          )}
          <Legality
            standing={row?.standing ?? null}
            pending={ready.browse === "pending"}
          />
          <EditionPicker
            editions={editions}
            selectedId={selected?.id ?? null}
            onSelect={(id) =>
              setCard({
                ...card,
                selectedId: id,
                // An open Edition report follows the picker.
                report:
                  card.report?.kind === "metadata" &&
                  card.report.editionId !== null
                    ? { kind: "metadata", editionId: id }
                    : card.report,
              })
            }
          />
          {/* With one Edition the picker already says everything this block would repeat. */}
          {selected && editions.length > 1 && (
            <SelectedEdition edition={selected} />
          )}
          <Where where={where} places={places} />
          <p
            ref={sentNoteRef}
            role="status"
            className="m-0 min-w-0 break-words text-meta text-text empty:sr-only"
          >
            {sentNote}
          </p>
          <ReviewOwnersProvider>
            <FriendsWhoHaveThis
              printingId={ready.printing.id}
              editionId={selected?.id ?? null}
              action={(copy) => (
                // One group per row, so on a phone Review wraps with its row's control, never alone.
                <LenderControls
                  comeback={comeback}
                  cardKey={cardKey}
                  friendId={copy.collector_id}
                  editionId={copy.edition_id}
                >
                  <AskControl
                    friend={copy}
                    card={copyCard(
                      copy,
                      editions.find((edition) => edition.id === copy.edition_id)
                        ?.imageUrl ?? null
                    )}
                    cap={copyCap(copy)}
                    lendable={lendableText(copy)}
                    text="Ask to Borrow"
                  />
                  <ReviewDraft
                    friend={copy}
                    editionId={copy.edition_id}
                    onReview={(review) => {
                      // The popup is modal and the drafts tray sits behind it: it closes, giving focus back to the
                      // tile, and the composer opens over the page with that tile as its opener. Sending from it
                      // brings the collector back to this card (the Edition now picked), on this lender's control.
                      const opener = returnFocus?.current ?? null;
                      const shown = selected?.id ?? request?.editionId ?? null;
                      const back: CardRequest | null = request && {
                        ...request,
                        editionId: shown,
                        row:
                          request.row?.edition_id === shown
                            ? request.row
                            : null,
                      };
                      onClose();
                      review(opener, {
                        onSent: (message) => {
                          if (!back || !onReopen) return false;
                          comeback.current = {
                            key: `${back.printingId}:${back.editionId ?? ""}`,
                            friendId: copy.collector_id,
                            editionId: copy.edition_id,
                            message,
                            focused: false,
                            said: false,
                          };
                          if (onReopen(back)) return true;
                          comeback.current = null;
                          return false;
                        },
                      });
                    }}
                  />
                </LenderControls>
              )}
            />
          </ReviewOwnersProvider>
          <AskToTrade printingId={ready.printing.id} />
        </>
      )}
      <p role="alert" className="m-0 text-meta text-danger">
        {lateFailure}
      </p>
    </CardPopup>
  );
}

/** One lender row's controls. When a Borrow Request sent from this card brought the collector back to it, focus goes to
 * the first control here once the row is drawn (the popup's own opening focus has been given by then), unless the
 * collector has already moved focus into the card. */
function LenderControls({
  comeback,
  cardKey,
  friendId,
  editionId,
  children,
}: {
  comeback: RefObject<Comeback | null>;
  cardKey: string;
  friendId: string;
  editionId: string;
  children: ReactNode;
}) {
  const group = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const back = comeback.current;
    if (
      !back ||
      back.focused ||
      back.key !== cardKey ||
      back.friendId !== friendId ||
      back.editionId !== editionId
    )
      return;
    back.focused = true;
    // After the composer's own dialog has given focus back (it runs in the same commit as the send).
    queueMicrotask(() => {
      const control = group.current?.querySelector<HTMLElement>(
        "button:not(:disabled)"
      );
      const active = document.activeElement;
      const idle =
        !active ||
        active === document.body ||
        active === group.current?.closest("dialog") ||
        active.hasAttribute("data-autofocus");
      if (control?.isConnected && idle) control.focus();
    });
  });
  return (
    <span ref={group} className="inline-flex items-center gap-x-2 empty:hidden">
      {children}
    </span>
  );
}

/** Which row of each Friend carries Review: one per Friend with a draft, however many of their finishes are in it. A
 * claim is made per Friend and tier: "drafted" by rows that are in the draft, "first" by every visible row of a Friend
 * with a draft, so the first one in list order (the first to claim, in layout order) holds each. */
type ReviewTier = "drafted" | "first";

type ReviewOwners = {
  /** `${tier}:${friend's collector id}` to the key of the row that holds that claim. */
  owners: Record<string, string>;
  claim: (tier: ReviewTier, friendId: string, rowKey: string) => void;
  release: (tier: ReviewTier, friendId: string, rowKey: string) => void;
};

const ReviewOwnersContext = createContext<ReviewOwners | null>(null);

function ReviewOwnersProvider({ children }: { children: ReactNode }) {
  const [owners, setOwners] = useState<Record<string, string>>({});
  const claim = useCallback(
    (tier: ReviewTier, friendId: string, rowKey: string) =>
      setOwners((current) =>
        `${tier}:${friendId}` in current
          ? current
          : { ...current, [`${tier}:${friendId}`]: rowKey }
      ),
    []
  );
  const release = useCallback(
    (tier: ReviewTier, friendId: string, rowKey: string) =>
      setOwners((current) => {
        const { [`${tier}:${friendId}`]: held, ...rest } = current;
        return held === rowKey ? rest : current;
      }),
    []
  );
  const value = useMemo(
    () => ({ owners, claim, release }),
    [owners, claim, release]
  );
  return (
    <ReviewOwnersContext.Provider value={value}>
      {children}
    </ReviewOwnersContext.Provider>
  );
}

/** Holds a tier's claim while `active`; a row that goes inactive or leaves gives it up, and an active row takes over. */
function useReviewClaim(
  reviews: ReviewOwners | null,
  tier: ReviewTier,
  friendId: string,
  rowKey: string,
  active: boolean
) {
  const vacant = reviews ? !(`${tier}:${friendId}` in reviews.owners) : true;
  const claim = reviews?.claim;
  const release = reviews?.release;
  useLayoutEffect(() => {
    if (!active || !release) return;
    return () => release(tier, friendId, rowKey);
  }, [active, release, tier, friendId, rowKey]);
  useLayoutEffect(() => {
    if (active && vacant) claim?.(tier, friendId, rowKey);
  }, [active, vacant, claim, tier, friendId, rowKey]);
}

/** The drafts tray's Review, which the modal popup covers, once the Friend has a draft: beside the stepper of a row that
 * is in it (the first such row when several are), or, when none of the Friend's rows here is, beside the Friend's first
 * row, which keeps its Ask to borrow. A Friend's other rows never have a Review. */
function ReviewDraft({
  friend,
  editionId,
  onReview,
}: {
  friend: DraftFriend;
  editionId: string;
  onReview: (
    review: (opener: HTMLElement | null, options?: ReviewOptions) => void
  ) => void;
}) {
  const drafts = useBorrowDrafts();
  const reviews = useContext(ReviewOwnersContext);
  const friendId = friend.collector_id;
  const rowKey = `${friendId}:${editionId}`;
  const hasDraft =
    drafts?.drafts.some((draft) => draft.friend.collector_id === friendId) ??
    false;
  const drafted = (drafts?.quantity(friendId, editionId) ?? 0) > 0;
  useReviewClaim(reviews, "drafted", friendId, rowKey, drafted);
  useReviewClaim(reviews, "first", friendId, rowKey, hasDraft);
  const draftedOwner = reviews?.owners[`drafted:${friendId}`];
  const holder = draftedOwner ?? reviews?.owners[`first:${friendId}`];
  if (!drafts || !hasDraft || holder !== rowKey) return null;
  return (
    <Button
      variant="primary"
      aria-label={`Review Borrow Request to ${friend.display_name}`}
      onClick={() =>
        onReview((opener, options) =>
          drafts.review(friend.collector_id, opener, options)
        )
      }
    >
      Review
    </Button>
  );
}

/** Known Format standings and one collector-facing summary for unknown ones. */
function Legality({
  standing,
  pending,
}: {
  standing: EditionStandings | null;
  pending: boolean;
}) {
  const headingId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <h3 id={headingId} className={HEADING}>
        Legality
      </h3>
      {standing ? (
        <FormatStandings standing={standing} labelledBy={headingId} />
      ) : (
        <p className={META}>
          {pending ? "Loading legality…" : "Legality unavailable"}
        </p>
      )}
    </div>
  );
}

/** The Printing's Editions as toggle buttons: Variant, copies owned, price, and the badges. */
function EditionPicker({
  editions,
  selectedId,
  onSelect,
}: {
  editions: PopupEdition[];
  selectedId: string | null;
  onSelect: (id: string) => void;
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
            <span className="font-semibold">
              {variantLabel(edition.descriptor)}
            </span>
            <span className="text-text-muted tabular-nums">
              {edition.owned === null
                ? "Copies owned unknown"
                : edition.owned > 0
                  ? `${edition.owned.toLocaleString()} owned`
                  : "Not owned"}
            </span>
            {edition.active && (
              <span className={`${TILE_PRICE} min-w-0 tabular-nums`}>
                <EditionPrice editionId={edition.id} />
              </span>
            )}
            {edition.reviewed && <Pill>Owner Reviewed</Pill>}
            {!edition.active && <Pill tone="unverified">Unavailable</Pill>}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The picked Edition: its source and evidence, and its full price sentence. */
function SelectedEdition({ edition }: { edition: PopupEdition }) {
  return (
    <div
      role="group"
      aria-label="Selected Edition"
      className="flex flex-col gap-1 text-meta"
    >
      <p className="m-0">
        <strong>{variantLabel(edition.descriptor)}</strong>
        {edition.reviewed && " · Owner reviewed manual Edition"}
        {edition.evidenceUrl && (
          <>
            {" · "}
            <a href={edition.evidenceUrl} target="_blank" rel="noreferrer">
              Reviewed Evidence
            </a>
          </>
        )}
      </p>
      {edition.active ? (
        <p className="m-0 text-text-muted">
          <EditionPrice key={edition.id} editionId={edition.id} />
        </p>
      ) : (
        <p className="m-0 text-text-muted">
          This Edition is unavailable: it has no price and can't be added.
        </p>
      )}
    </div>
  );
}

/** Where the picked Edition's copies are: each Location that holds some, by path. */
function Where({
  where,
  places,
}: {
  where: ReturnType<typeof useCopiesWhere>;
  places: Places;
}) {
  const headingId = useId();
  const leaves =
    where.state === "ready"
      ? where.holdings
          .map((holding) => ({
            id: holding.location_id,
            quantity: Number(holding.quantity) || 0,
            path: places.path(holding.location_id) ?? holding.location_name,
          }))
          .sort((a, b) => byPath.compare(a.path, b.path))
      : [];
  const total = leaves.reduce((sum, leaf) => sum + leaf.quantity, 0);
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
            : total > 0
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

/** Whether the browser says the device is offline. A request that fails with no answer while this is true is called
 * offline; the browser's report is the only evidence, so nothing polls. */
const offlineNow = () => typeof navigator !== "undefined" && !navigator.onLine;

/** How long the Add control stays disabled after an add commits. A second tap inside this window is the same press
 * arriving twice, not a second add: the first request often finishes in tens of milliseconds, so without the window the
 * second tap would add a hidden extra copy under the first one's message. */
export const ADD_GUARD_MS = 600;

/** The Add row's last trouble: the Edition it was for, and what to say about it. */
type AddNote = {
  editionId: string;
  words: string;
  retry: boolean;
  text: string;
};

/**
 * The Add row: Collection | Location | − N + | Add N. The Location chosen stays chosen while the page is open (the
 * popup stays mounted). Add N puts physical copies in a Storage Leaf through a batch add of one item (#175), with an
 * Undo record.
 */
function AddRows({
  cardName,
  pendingFor,
  edition,
  places,
  alsoOffer,
  location: locationId,
  onLocation,
  onAdded,
  onAddFailed,
  onAddStarted,
  onUndone,
  renderAddFeedback,
}: {
  cardName: string;
  pendingFor: (editionId: string) => { current: AddCommand | null };
  edition: PopupEdition;
  places: Places;
  alsoOffer: Place | null;
  location: string | null;
  onLocation: (id: string) => void;
  onAdded: (added: AddedCards) => Promise<InlineUndo | null>;
  /** Catalog keeps a failure reachable when its Add row closed during the request. */
  onAddFailed?: (message: string) => void;
  onAddStarted?: () => void;
  /** The Add row's Undo took the copies out again. */
  onUndone: () => void;
  renderAddFeedback?: AddFeedbackRenderer;
}) {
  const headingId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  // The toast's Undo for the last add, offered here while the popup covers the toast.
  const [undo, setUndo] = useState<InlineUndo | null>(null);
  const [undoing, setUndoing] = useState(false);
  const latestAdd = useRef(0);
  useLayoutEffect(() => {
    if (!renderAddFeedback) return undo?.claimInline?.();
  }, [undo, renderAddFeedback]);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useShownToastId();
  const leaves =
    alsoOffer && !places.leaves.some((leaf) => leaf.id === alsoOffer.id)
      ? [alsoOffer, ...places.leaves]
      : places.leaves;
  // The chosen Location while it still exists, else Unsorted (the Location every collector has), else the first.
  const location =
    leaves.find((leaf) => leaf.id === locationId) ??
    leaves.find((leaf) => leaf.label === "Unsorted") ??
    leaves[0];
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  // The Editions whose Add is in flight or inside the guard window after it committed, each with its own cooldown. A ref,
  // so a second activation in the same tick as the first is blocked before any re-render; `settling` mirrors the
  // cooldowns for the control's look, so the handler and aria-disabled always agree.
  const guarded = useRef(new Set<string>());
  const guardTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [settling, setSettling] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  useEffect(
    () => () => {
      for (const timer of guardTimers.current.values()) clearTimeout(timer);
      guardTimers.current.clear();
    },
    []
  );
  const [done, setDone] = useState("");
  // What a press on the copies stepper says, with the stepper's name: only a press speaks, so the count going back to
  // 1 after an add stays quiet and the add's own message is the only thing heard.
  const [stepped, setStepped] = useState("");
  const words = (of: PopupEdition) =>
    `${cardName} ${variantLabel(of.descriptor)}`;
  // The last add's trouble: the Edition it was for (an add that may have completed stays resendable, kept by the
  // gallery), and what to say about it.
  const heldNote = (of: PopupEdition): AddNote | null =>
    pendingFor(of.id).current
      ? {
          editionId: of.id,
          words: words(of),
          retry: true,
          text: addFailed("", true, offlineNow()),
        }
      : null;
  const [note, setNote] = useState<AddNote | null>(() => heldNote(edition));
  const usable = edition.active;
  const shown = useRef(edition.id);
  shown.current = edition.id;
  // Another Edition was picked: the count stays and the last Edition's result line goes. An add that may have
  // completed is not forgotten: the Edition picked now says so if it holds one, else the note names the other one.
  const [shownFor, setShownFor] = useState(edition.id);
  if (shownFor !== edition.id) {
    ++latestAdd.current;
    setShownFor(edition.id);
    setUndoing(false);
    setDone("");
    setUndo(null);
    setNote(
      heldNote(edition) ??
        (note?.retry && note.editionId !== edition.id ? note : null)
    );
  }
  const failure = !note
    ? ""
    : note.editionId === edition.id
      ? note.text
      : addMayHaveCompletedFor(note.words);

  async function add() {
    if (!location || busy || guarded.current.has(edition.id)) return;
    guarded.current.add(edition.id);
    const request = ++latestAdd.current;
    onAddStarted?.();
    setBusy(true);
    setUndoing(false);
    setDone("");
    setStepped("");
    setUndo(null);
    setNote(null);
    const sent = edition;
    const outcome = await addToCollection(
      location.id,
      location.label,
      sent.id,
      count,
      pendingFor(sent.id)
    );
    setBusy(false);
    if (outcome.ok) {
      // The Add control stays disabled for a moment, so a quick second tap doesn't add a hidden extra copy.
      if (mounted.current) {
        const editionId = sent.id;
        clearTimeout(guardTimers.current.get(editionId));
        guarded.current.add(editionId);
        setSettling((current) => new Set(current).add(editionId));
        guardTimers.current.set(
          editionId,
          setTimeout(() => {
            guardTimers.current.delete(editionId);
            guarded.current.delete(editionId);
            setSettling((current) => {
              const next = new Set(current);
              next.delete(editionId);
              return next;
            });
          }, ADD_GUARD_MS)
        );
      }
      // A batch that may have completed earlier is settled first (#196): its copies are reported, and this press's
      // are not sent until the next one.
      const copiesAdded = outcome.items.reduce(
        (sum, item) => sum + item.quantity,
        0
      );
      // As in the add bar, only the settled copies leave the count; when that covers all of it, this is a plain success.
      const settledQuantity = outcome.settledEarlier
        ? outcome.items
            .filter((item) => item.editionId === shown.current)
            .reduce((sum, item) => sum + item.quantity, 0)
        : count;
      const remaining = count - settledQuantity;
      const stillPending = outcome.settledEarlier && remaining > 0;
      setDone(
        stillPending
          ? earlierAddFinishedFor(copiesAdded, words(sent), outcome.path)
          : addedText(copiesAdded, outcome.path)
      );
      setCount(Math.max(1, remaining));
      const offered = await onAdded({
        locationId: outcome.locationId,
        path: outcome.path,
        items: outcome.items,
        copies: outcome.copies,
        ownerRevision: outcome.ownerRevision,
        undoId: outcome.undoId,
        from: "popup",
        announcedInline: mounted.current && shown.current === sent.id,
        presentsInlineUndo: () =>
          mounted.current &&
          shown.current === sent.id &&
          request === latestAdd.current &&
          !!addButton.current?.closest("dialog[open]"),
      });
      if (
        mounted.current &&
        shown.current === sent.id &&
        request === latestAdd.current
      )
        setUndo(() => offered);
    } else {
      guarded.current.delete(sent.id);
      if (onAddFailed && (!mounted.current || shown.current !== sent.id)) {
        onAddFailed(addFailed(outcome.code, outcome.retry, offlineNow()));
        return;
      }
      setNote({
        editionId: sent.id,
        words: words(sent),
        retry: outcome.retry,
        text: addFailed(outcome.code, outcome.retry, offlineNow()),
      });
      if (outcome.code === "LOCATION_NOT_FOUND") places.reload();
    }
  }

  async function undoAdd() {
    if (!undo || undoing) return;
    setUndoing(true);
    const request = latestAdd.current;
    const result = await undo();
    // Data effects outlive presentation ownership, including close/reopen.
    if (result.undone) onUndone();
    if (!mounted.current || request !== latestAdd.current) return;
    setUndoing(false);
    setUndo(() => result.next);
    if (result.message) setDone(result.message);
    // Undo goes once it is used: focus moves on to Add, beside it.
    if (!result.next) addButton.current?.focus();
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 id={headingId} className={HEADING}>
        Add
      </h3>
      <div role="group" aria-label="Add to Collection" className={ROW}>
        <span className={ROW_LABEL}>Location</span>
        <div className="min-w-0 flex-1 basis-40">
          <Select
            label="Location"
            labelHidden
            value={location?.id ?? ""}
            disabled={!leaves.length}
            onChange={(event) => onLocation(event.target.value)}
          >
            {leaves.length ? (
              leaves.map((leaf) => (
                <option key={leaf.id} value={leaf.id}>
                  {leaf.label}
                </option>
              ))
            ) : (
              <option value="">
                {places.state === "failed"
                  ? "Locations unavailable"
                  : "Loading Locations…"}
              </option>
            )}
          </Select>
        </div>
        <Stepper
          label="Copies to add"
          value={count}
          onChange={(next) => {
            setCount(next);
            setStepped(`Copies to add ${next}`);
          }}
          min={1}
          max={MAX_ADD}
          disabled={!usable}
          announceValue={false}
        />
        <Button
          ref={addButton}
          variant="primary"
          disabled={!usable || !location}
          aria-disabled={busy || settling.has(edition.id) || undefined}
          onClick={() => void add()}
        >
          Add {count}
        </Button>
      </div>
      {!usable && (
        <p className={META}>
          This Edition is unavailable, so it can't be added.
        </p>
      )}
      <p aria-live="polite" className="sr-only">
        {stepped}
      </p>
      {renderAddFeedback ? (
        renderAddFeedback(onUndone, () => addButton.current?.focus())
      ) : (
        <div className={ROW}>
          <p role="status" className="m-0 min-w-0 flex-1 text-meta text-text">
            {done}
          </p>
          {undo && undo.isAvailable() && done && (
            <Button
              aria-disabled={undoing || undefined}
              onClick={() => void undoAdd()}
            >
              Undo
            </Button>
          )}
        </div>
      )}
      <p role="alert" className="m-0 text-meta text-danger">
        {failure}
      </p>
      {/* The same add, sent again under its own key, so a copy that did go through is not added twice. */}
      {note?.retry && note.editionId === edition.id && (
        <div>
          <Button
            onClick={() => {
              // This button leaves while the add runs: focus goes to Add, which is beside it.
              addButton.current?.focus();
              void add();
            }}
          >
            Retry
          </Button>
        </div>
      )}
    </div>
  );
}
