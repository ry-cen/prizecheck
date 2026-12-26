import type { Route } from "../shell/useRoute";
import { isPlainClick } from "../../../shell/appLink";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronLeft } from "lucide-react";
import type { BrowseEdition } from "../catalog_browse_generated";
import { POKEMON_DECK_GROUPING } from "../deckGroups";
import {
  createDeck,
  DeckError,
  getDeck,
  setTargetFormat,
  type DeckDetail,
  type DeckList,
  type DeckListCommandResult,
  type DeckListMove,
  type TreeNode,
} from "../decks_generated";
import { PageHeader } from "../../../shell/PageHeader";
import { Button } from "../../../ui/Button";
import { useToast } from "../../../ui/Toast";
import { CompleteDeckButton } from "../../../ui/CompleteDeck";
import { Icon } from "../../../ui/Icon";
import { HeadingField } from "../../../ui/HeadingField";
import {
  DRAFT,
  SAVED,
  SaveStatus,
  combineSaves,
  type SaveState,
} from "../../../ui/SaveStatus";
import { useNewDeck, type CreateOutcome } from "../../../ui/useNewDeck";
import { Segmented, segmentId } from "../../../ui/Segmented";
import { MOBILE_QUERY, useMediaQuery } from "../../../workspace/media";
import { CompetitionNotice, DeckSurplus } from "./Surplus";
import { usePutAway } from "./usePutAway";
import { CheaperVersionsDialog, CheaperVersionsOffer } from "./CheaperVersions";
import { CompleteDeck } from "./CompleteDeck";
import {
  switchDeltas,
  switchedMessage,
  switchMoves,
} from "./cheaperVersionsModel";
import { getDeckCost, type CheaperLine } from "../prices_generated";
import { applyMoves, keepPlace } from "../../../deckListOrder";
import { CopySheet } from "./CopySheet";
import { DeckCostLine } from "../../../prices/DeckCostLine";
import { useDeckCover } from "./useDeckCover";
import { useDeckRename } from "./DeckRename";
import { DeckListBody, reorderGroup, type OpenSheet } from "./DeckListViews";
import { deckListModel, type DeckView } from "./deckListModel";
import { GatherDialog } from "./GatherDialog";
import { FormatResultsDialog } from "./FormatResultsDialog";
import { useDeckActions } from "./useDeckActions";
import { flaggedLines, resultFor, type TargetFormat } from "./targetFormat";
import { TargetFormatControl } from "./TargetFormatControl";
import { useCardsRevision, useDeckCost } from "../../../prices/useDeckCost";
import { useGatherToast } from "./useGatherToast";
import { variantLabel } from "../variantLabel";
import { DeckLibrary } from "./DeckLibrary";
import { editionText, type DeckLine } from "./deckListModel";
import { DeckDragBadge, dropLook, useDeckDrag } from "./useDeckDrag";
import { moveLine, useDeckListEdits } from "./useDeckListEdits";
import { useLineReorder } from "../../../ui/useLineReorder";
import { useDeckListChanged } from "./deckListChanged";
import { DeckReadinessSummary } from "./DeckReadinessSummary";
import type { DeckListEdit } from "./useDeckListEdits";
import { copiesToGo } from "./deckReadiness";

const NO_CHEAPER: CheaperLine[] = [];
/** The Deck's cost with what cheaper versions save (#794), which only the deck builder shows. */
const costWithCheaper = (deckId: string, signal: AbortSignal) =>
  getDeckCost(deckId, signal, true);

type Props = {
  /** The Deck's id, from the address /decks/<id>; null for New Deck (/decks/new), a Deck that doesn't exist yet. */
  deckId: string | null;
  /** A New Deck was created: its address replaces /decks/new, and this page stays on it. */
  onCreated: (deckId: string) => void;
  address: string;
  onNavigate: Route["navigate"];
  onCloseCard: Route["closeOverlay"];
  /** Back to the Decks index (/decks). */
  onAllDecks: () => void;
  /** Import, which replaces the Deck List (/decks/<id>/replace, #215). */
  onReplaceList: () => void;
  /** Opens the Want List scoped to this Deck. */
  onWantList: () => void;
};

type Load =
  | { kind: "loading" }
  | { kind: "ready"; detail: DeckDetail; readinessToGet?: string }
  | { kind: "missing" }
  | { kind: "failed" };

type Pane = "library" | "deck";

const READ_NOTICE =
  "This Deck couldn't be loaded. Check your connection and try again.";

/** A new Deck's Deck List: empty, at the revision the database gives it (migration 029). */
const NEW_DECK_LIST: DeckList = { revision: 1, lines: [] };

async function createPokemonDeck(
  name: string,
  key: string
): Promise<CreateOutcome<TreeNode>> {
  try {
    const result = await createDeck({ name, idempotency_key: key });
    return { kind: "created", deck: result.location };
  } catch (cause) {
    if (cause instanceof DeckError && cause.code === "LOCATION_NAME_CONFLICT")
      return { kind: "conflict" };
    if (cause instanceof DeckError && cause.status === 422)
      return { kind: "invalid" };
    return { kind: "unknown" };
  }
}

const VIEWS = [
  { value: "rows", label: "Rows" },
  { value: "spread", label: "Spread" },
  { value: "piles", label: "Piles" },
] as const satisfies readonly { value: DeckView; label: string }[];

/** The search parameter that holds the Deck List layout the collector picked, so Back, Forward and a reload keep it. */
const LAYOUT_PARAM = "layout";

/** Layouts an address from before #878 names, as the views that replaced them: List became Rows and Stacked Piles. */
const OLD_LAYOUTS: Readonly<Record<string, DeckView>> = {
  list: "rows",
  stacked: "piles",
};

/** The layout an address names, reading an old name as its view; null when it names none or one that doesn't exist
 * (Rows, the default, applies). */
export function layoutInAddress(search: string): DeckView | null {
  const value = new URLSearchParams(search).get(LAYOUT_PARAM);
  if (value === null) return null;
  return (
    VIEWS.find((view) => view.value === value)?.value ??
    (Object.hasOwn(OLD_LAYOUTS, value) ? OLD_LAYOUTS[value] : null)
  );
}

/** `detail` with its Deck List in the order the moves on their way make (#880), so a reorder shows at once. */
function withMoves(
  detail: DeckDetail,
  moves: readonly DeckListMove[]
): DeckDetail {
  if (!moves.length) return detail;
  const lines = new Map(
    detail.deck_list.lines.map((line) => [line.edition_id, line])
  );
  return {
    ...detail,
    deck_list: {
      ...detail.deck_list,
      lines: applyMoves([...lines.keys()], moves).map((id) => lines.get(id)!),
    },
  };
}

/**
 * The deck builder (#176): opening a Deck on the Decks page shows its Deck List as the main area, with every
 * copy's ownership state and the cost, in Rows (the default), Spread and Piles (#878), and the card library in a
 * column on the right that scrolls on its own (#177). On a phone, Deck and Library tabs switch between the two, with the live count on the
 * Deck tab: a Deck that lists cards opens on Deck and an empty one on Library. Both stay mounted, so the library keeps
 * its search and results.
 *
 * Editing (#177): dragging a library tile onto the Deck List adds a copy, and the card popup's ±1 does too; a copy's
 * sheet has ±1 and Swap this copy for; dragging a copy onto the library, or Delete or Backspace on it, takes it off.
 * Every edit goes through the batch Deck List command, one at a time (useDeckListEdits), with an Undo toast.
 *
 * The header (#875) is one row: the Deck name, edited in place (#291, DeckRename), with the save label for every change
 * the page saves by itself (Deck List edits, the rename and the Target Format), and the Deck's actions on the right:
 * Complete deck N (#877), which opens the Complete deck panel (CompleteDeck): Gather opens the Pick List dialog (#179)
 * as the copy sheet's Gather does on its card, Swap, Ask, the cheaper versions and Buy missing (#181); then Import
 * (#215), Export and the ⋯ menu (useDeckActions). An Import's Undo runs from a toast outside the builder and announces
 * the change; the builder reads again (deckListChanged).
 *
 * Under the header, the summary strip: the count out of 60 with its bar, the Target Format control (#178), whose menu
 * changes the Target Format through its Deck List command and whose result opens the results dialog (a card-level issue
 * highlights its lines), where the Deck List's copies are (DeckReadinessSummary), and the cost. A copy's sheet has
 * Set as cover (#291): the Deck's cover on My Decks, which stays automatic until one is picked.
 *
 * New Deck (#874) opens this page on a Deck that doesn't exist yet: an empty name field with focus, the Library, and
 * no actions. Committing a name creates the Deck with it; a first card creates it as "New Deck" (useNewDeck) and goes
 * out once it exists, with every edit made meanwhile. Then the address becomes /decks/<id> and the same page goes on,
 * so the Library keeps its search and the edits on their way. Leaving before either creates nothing.
 */
export function DeckBuilderPage({
  deckId,
  onCreated,
  address,
  onNavigate,
  onCloseCard,
  onAllDecks,
  onReplaceList,
  onWantList,
}: Props) {
  const phone = useMediaQuery(MOBILE_QUERY);
  const idBase = useId();
  const creation = useNewDeck({
    create: createPokemonDeck,
    onCreated: (deck) => onCreated(deck.id),
  });
  const id = deckId ?? creation.deck?.id ?? null;
  // Opened as New Deck: the empty builder shows until the Deck's first read.
  const [startedNew] = useState(deckId === null);
  // The Library asks for the Deck it was opened on: a new Deck holds no copies, and a new query would reload the tiles
  // under the collector's first card.
  const [libraryDeck] = useState(deckId);
  // A new Deck renamed before its first read.
  const [renamed, setRenamed] = useState<TreeNode | null>(null);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [notice, setNotice] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const [readNotice, setReadNotice] = useState("");
  // The phone's tab: null until the first read picks it, then whatever the collector chooses. A new Deck starts on
  // Library.
  const [chosenPane, setPane] = useState<Pane | null>(
    deckId === null ? "library" : null
  );
  const url = new URL(address, window.location.origin);
  // The layout is the address's (`?layout=`); until one is picked, Rows, at every width (#878).
  const view = layoutInAddress(url.search) ?? "rows";
  // Picking a layout rewrites the current entry, so Back from the Want List (or a reload) finds the same layout.
  const chooseView = (next: DeckView) => {
    const to = new URL(url);
    to.searchParams.set(LAYOUT_PARAM, next);
    const target = to.pathname + to.search;
    if (target === url.pathname + url.search) return;
    onNavigate(target, { replace: true, preserveScroll: true });
  };
  const editionId = url.searchParams.get("edition");
  const copy = url.searchParams.get("copy");
  const ordinal = copy === null ? null : Number(copy);
  const cleanUrl = new URL(url);
  cleanUrl.searchParams.delete("edition");
  cleanUrl.searchParams.delete("copy");
  const sheetClosedAddress = cleanUrl.pathname + cleanUrl.search;
  const closeSheet = () => onCloseCard(sheetClosedAddress);
  const pendingGather = useRef<string | null>(null);
  // The Pick List dialog: open with the copy sheet's card (edition), or with none from Complete deck's Gather all.
  const [gather, setGather] = useState<{ edition: string | null } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const gatherOpener = useRef<HTMLElement | null>(null);
  const [completing, setCompleting] = useState(false);
  const [reviewingCheaper, setReviewingCheaper] = useState(false);
  const completeButton = useRef<HTMLButtonElement>(null);
  const [resultsOpen, setResultsOpen] = useState(false);
  // The Target Format a change in flight asks for, and the last failed attempt, whose key a retry reuses.
  const [changing, setChanging] = useState<TargetFormat | null>(null);
  const failedChange = useRef<{
    target: TargetFormat;
    revision: number;
    key: string;
  } | null>(null);
  // The Deck List revision a Target Format change produced: the cost isn't asked for again at it.
  const formatOnlyRevision = useRef<number | null>(null);
  const resultButton = useRef<HTMLButtonElement | null>(null);
  const reads = useRef(0);
  const readsInFlight = useRef(0);
  const countKnown = useRef(false);
  const pendingReplay = useRef(false);
  // The newest Deck List revision shown, from a read or an edit's answer (#177): a read that left before an edit
  // landed is behind it and is dropped (the edit queue reads again once it drains).
  const shownRevision = useRef(0);
  // After an edit takes a copy off from its control or its sheet: the Editions whose controls should take focus if
  // the control that had it left the page (#177).
  const refocus = useRef<string[] | null>(null);
  const deckListRef = useRef<HTMLElement>(null);
  const [sheetSince, setSheetSince] = useState(0);

  async function read() {
    await readDeck();
  }

  /** Reads the Deck and shows it, unless a newer read or a newer edit's answer came first; gives what it showed. */
  async function readDeck(): Promise<DeckDetail | null> {
    if (!id) return null;
    const ticket = ++reads.current;
    readsInFlight.current++;
    try {
      const detail = await getDeck(id);
      if (ticket !== reads.current) return null;
      if (detail.deck_list.revision < shownRevision.current) {
        if (!edits.busyNow() && !countKnown.current) {
          setReadFailed(true);
          setReadNotice(READ_NOTICE);
        }
        return null;
      }
      shownRevision.current = detail.deck_list.revision;
      countKnown.current = true;
      if (!edits.busyNow()) pendingReplay.current = false;
      setLoad({ kind: "ready", detail, readinessToGet: detail.to_get });
      setReadFailed(false);
      setReadNotice("");
      return detail;
    } catch (cause) {
      if (ticket !== reads.current) return null;
      setReadFailed(true);
      if (
        cause instanceof DeckError &&
        (cause.status === 404 || cause.status === 422)
      )
        setLoad({ kind: "missing" });
      else {
        setLoad((previous) =>
          previous.kind === "ready" ? previous : { kind: "failed" }
        );
        setReadNotice(READ_NOTICE);
      }
      return null;
    } finally {
      readsInFlight.current--;
    }
  }

  function invalidateCount() {
    countKnown.current = false;
    setLoad((previous) =>
      previous.kind === "ready"
        ? { ...previous, readinessToGet: undefined }
        : previous
    );
  }

  /** Server-side changes invalidate the count before requesting the current Deck. */
  function refreshCount() {
    void rereadFresh();
  }

  /** A re-read some command asked for because the server may have moved: never keeps the old count. */
  function rereadFresh() {
    invalidateCount();
    return readDeck();
  }

  /** Coalesce deferred replays until the edit queue is no longer busy. */
  function settleReads() {
    if ((pendingReplay.current || !countKnown.current) && !edits.busyNow()) {
      pendingReplay.current = false;
      void read();
    }
  }

  /** Supersede reads before a command; every command outcome settles the deferred replay. */
  function beginCommand(): () => void {
    const dropped = readsInFlight.current > 0;
    pendingReplay.current ||= dropped;
    reads.current++;
    return () => {
      pendingReplay.current ||= dropped;
      settleReads();
    };
  }

  /** An edit's answer (#177): its Deck List, Target Format and result show at once; the read that follows once the
   * edits drain brings the ownership, checks and surplus up to date. */
  function applyResult(result: DeckListCommandResult) {
    countKnown.current = false;
    shownRevision.current = Math.max(
      shownRevision.current,
      result.deck_list.revision
    );
    setLoad((previous) =>
      previous.kind === "ready" &&
      result.deck_list.revision >= previous.detail.deck_list.revision
        ? {
            ...previous,
            kind: "ready",
            // The command updates the list without acquisition counts; a failed read must not revive the old count.
            readinessToGet: undefined,
            detail: {
              ...previous.detail,
              deck_list: result.deck_list,
              target_format: result.target_format,
              format_checks:
                result.format_checks ?? previous.detail.format_checks,
              // A cover whose line left the Deck List is cleared with it, as the server does.
              cover_edition_id: result.deck_list.lines.some(
                (line) =>
                  line.edition_id === (previous.detail.cover_edition_id ?? null)
              )
                ? (previous.detail.cover_edition_id ?? null)
                : null,
            },
          }
        : previous
    );
  }

  /** Change the Target Format through its Deck List command (revision-checked, idempotent), one at a time. */
  async function changeTarget(target: TargetFormat) {
    // Not while Deck List edits are on their way: they move the revision this command is checked against.
    if (load.kind !== "ready" || changing || edits.busy) return;
    const current = load.detail;
    if (target === current.target_format) return;
    const revision = current.deck_list.revision;
    const retry = failedChange.current;
    const key =
      retry && retry.target === target && retry.revision === revision
        ? retry.key
        : crypto.randomUUID();
    failedChange.current = null;
    setChanging(target);
    setNotice("");
    const settle = beginCommand();
    try {
      const result = await setTargetFormat(id!, {
        target_format: target,
        revision,
        idempotency_key: key,
      });
      formatOnlyRevision.current = result.deck_list.revision;
      setLoad((previous) =>
        previous.kind === "ready"
          ? {
              ...previous,
              kind: "ready",
              detail: {
                ...previous.detail,
                deck_list: result.deck_list,
                target_format: result.target_format,
                format_checks:
                  result.format_checks ?? previous.detail.format_checks,
              },
            }
          : previous
      );
      settle();
    } catch (cause) {
      if (cause instanceof DeckError && cause.status === 409) {
        // Mark the count unknown and refresh the Deck before explaining the conflicting Target Format change.
        const fresh = await rereadFresh();
        setNotice(
          fresh
            ? "This Deck changed somewhere else, so its Target Format wasn't changed. It's up to date now: try again."
            : "This Deck changed somewhere else, so its Target Format wasn't changed."
        );
      } else if (cause instanceof DeckError && cause.status === 404) {
        setLoad({ kind: "missing" });
      } else {
        failedChange.current = { target, revision, key };
        setNotice(
          "The Target Format couldn't be changed. Check your connection and try again."
        );
        settle();
      }
    } finally {
      setChanging(null);
    }
  }

  // The shell starts each new entry at the top and restores a history entry's position (waiting out the read below),
  // so the page doesn't scroll itself.
  // A new Deck is read once it is created.
  useLayoutEffect(() => {
    if (id) void read();
  }, [id]);
  useDeckListChanged(id ?? "", refreshCount);
  useEffect(() => {
    if (!readFailed) return;
    const retry = () => void read();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [readFailed, id]);

  const detail = load.kind === "ready" ? load.detail : null;
  // A Deck that already lists cards opens on its Deck tab and an empty one on Library, picked once from the first read,
  // so adding the first card from Library doesn't switch tabs and a tab the collector chose stays.
  if (chosenPane === null && detail)
    setPane(detail.deck_list.lines.length > 0 ? "deck" : "library");
  const pane = chosenPane ?? "library";
  const edits = useDeckListEdits({
    deckId: id ?? "",
    deckList: detail?.deck_list ?? (creation.deck ? NEW_DECK_LIST : null),
    onResult: applyResult,
    onSettled: () => {
      // The hook emits this only for dirty commands, including a refused Undo after an external change.
      invalidateCount();
      settleReads();
    },
    reread: async () => (await rereadFresh())?.deck_list ?? null,
    onMissing: () => setLoad({ kind: "missing" }),
  });
  const coverId = detail?.cover_edition_id ?? null;
  const cover = useDeckCover({
    deckId: id ?? "",
    coverId,
    beginCommand,
    onCover: (id) =>
      setLoad((previous) =>
        previous.kind === "ready"
          ? {
              ...previous,
              kind: "ready",
              detail: { ...previous.detail, cover_edition_id: id },
            }
          : previous
      ),
    reread: rereadFresh,
    onMissing: () => setLoad({ kind: "missing" }),
  });
  const rename = useDeckRename({
    deckId: id ?? "",
    deck: detail?.deck ?? renamed ?? creation.deck,
    create: creation.named,
    beginCommand,
    onRenamed: (deck) => {
      setRenamed(deck);
      setLoad((previous) =>
        previous.kind === "ready"
          ? { ...previous, detail: { ...previous.detail, deck } }
          : previous
      );
    },
    reread: rereadFresh,
    onMissing: () => setLoad({ kind: "missing" }),
  });
  /** A Deck List edit; a new Deck's first one creates it. */
  const edit = (next: DeckListEdit) => {
    if (!id) creation.unnamed();
    edits.edit(next);
  };
  /** One Edition, `delta` copies on or off the Deck List, as one edit. */
  const step = (editionId: string, name: string, delta: bigint) =>
    edit({
      deltas: new Map([[editionId, delta]]),
      names: new Map([[editionId, name]]),
      message:
        delta > 0n ? `Added ${delta} ${name}.` : `Removed ${-delta} ${name}.`,
    });
  /** Swap one copy of a line for another Edition of its Card Identity: one batch, so one Undo puts it back. An Edition
   * not listed yet keeps the line's place (#880). */
  const swap = (line: DeckLine, row: BrowseEdition) => {
    const from = line.line.edition_id;
    refocus.current = [row.edition_id, from];
    closeSheet();
    edit({
      deltas: new Map([
        [from, -1n],
        [row.edition_id, 1n],
      ]),
      moves:
        edits.quantityOf(row.edition_id) === 0n
          ? [keepPlace(from, row.edition_id)]
          : [],
      names: new Map([
        [from, line.line.name],
        [row.edition_id, row.name],
      ]),
      message: `Swapped a copy of ${line.line.name} (${editionText(line)}) for ${row.name} (${row.set_name} · ${row.collector_number} · ${variantLabel(row.descriptor)}).`,
    });
  };
  // Reordering a line within its card-type group (#880): one move per edit, with the Undo toast.
  const reorder = useLineReorder((line, move) =>
    edit(
      moveLine({ edition_id: line.id, name: line.name }, move.side, move.anchor)
    )
  );
  const drag = useDeckDrag({
    enabled: !phone,
    onDrop: (payload) =>
      step(
        payload.editionId,
        payload.name,
        payload.from === "library" ? 1n : -1n
      ),
  });
  // A copy taken off from its control (Delete, or −1 in its sheet) can take that control with it: once the edits
  // have landed, focus moves to the line's last control, or else to the toast's Undo.
  useEffect(() => {
    const wanted = refocus.current;
    // busyNow, not busy: React can run the previous commit's effect late, after the keypress that set `wanted` has
    // queued its edit; that render's own busy is stale and would use up `wanted` while the control is still there.
    if (!wanted || edits.busyNow() || editionId) return;
    refocus.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    for (const id of wanted) {
      const controls = deckListRef.current?.querySelectorAll<HTMLElement>(
        `[data-edition-id="${CSS.escape(id)}"]`
      );
      const last = controls?.[controls.length - 1];
      if (last) {
        last.focus();
        return;
      }
    }
    edits.focusUndo();
  });
  // A Target Format change moves the Deck List revision, not the cards, so it doesn't ask for the cost again.
  const cardsRevision = useCardsRevision(
    detail?.deck_list.revision ?? null,
    formatOnlyRevision.current
  );
  const cost = useDeckCost(
    id ?? "",
    detail?.deck_list.revision ?? null,
    detail?.owner_revision ?? null,
    refreshCount,
    costWithCheaper,
    detail?.settings_revision ?? null,
    cardsRevision
  );
  // Put away for the surplus group (#180): its dialog and Undo toast outlive the phone's Deck and Library tabs.
  const putAway = usePutAway({
    deckId: id ?? "",
    deckName: detail?.deck.name ?? "",
    surplus: detail?.surplus,
    onChanged: refreshCount,
  });
  // A reorder on its way shows at once (#880); the key keeps the model while the moves stay the same.
  const moving = JSON.stringify(edits.pendingMoves);
  const model = useMemo(
    () =>
      detail
        ? deckListModel(
            withMoves(detail, edits.pendingMoves),
            POKEMON_DECK_GROUPING
          )
        : null,
    [detail, moving]
  );
  const gathered = useGatherToast(detail?.deck.name ?? "", refreshCount);
  // The cheaper-versions review shows and applies the lines of a priced answer, whose switches are relative to the Deck
  // as read. Without one it keeps the last lines with Switch off and says why: the cost is being read again, or its
  // prices couldn't be checked. A priced answer with no lines closes it and says so.
  const pricedCheaper =
    cost?.kind === "cost" && cost.cost.cheaper_versions?.status === "priced"
      ? cost.cost.cheaper_versions.lines
      : null;
  const [lastCheaper, setLastCheaper] = useState(NO_CHEAPER);
  if (pricedCheaper && pricedCheaper !== lastCheaper)
    setLastCheaper(pricedCheaper);
  const cheaperNotice = pricedCheaper
    ? ""
    : cost === null
      ? "Checking prices again…"
      : "Prices couldn't be checked, so nothing can be switched now.";
  const kit = useToast();
  useEffect(() => {
    if (!reviewingCheaper || pricedCheaper === null || pricedCheaper.length)
      return;
    setReviewingCheaper(false);
    kit.show({ message: "No cheaper versions are left to switch to." });
  }, [reviewingCheaper, pricedCheaper, kit]);
  const targetResult = detail
    ? resultFor(detail.format_checks, detail.target_format)
    : null;
  const flagged = useMemo(() => flaggedLines(targetResult), [targetResult]);
  const deckActions = useDeckActions({
    deckId: id ?? "",
    detail,
    countReady:
      !edits.busy && load.kind === "ready" && load.readinessToGet !== undefined,
    result: changing ? null : targetResult,
    target: changing ?? detail?.target_format ?? "standard",
    read: refreshCount,
    onAllDecks,
    onReplaceList,
    onWantList,
    phone,
    onBuy: () => {
      setCompleting(false);
      return completeButton.current;
    },
  });
  // The save label: a Deck List edit waiting for Try again is explained, with its Try again, by the banner under the
  // header; a Target Format change that got no answer is sent again from the label, until a read shows it landed.
  const failedTarget =
    load.kind === "ready" &&
    failedChange.current?.target !== load.detail.target_format
      ? failedChange.current
      : null;
  const saves: SaveState[] = [
    edits.notice?.retry
      ? { kind: "failed", retry: null }
      : edits.busy
        ? { kind: "saving" }
        : SAVED,
    failedTarget
      ? {
          kind: "failed",
          retry: () => void changeTarget(failedTarget.target),
        }
      : changing
        ? { kind: "saving" }
        : SAVED,
    rename.save,
    creation.save,
  ];
  // Until anything is sent, a new Deck says when it saves.
  const saveState = !id && !creation.pending ? DRAFT : combineSaves(saves);
  const open: OpenSheet = (line, ordinal, element) => {
    opener.current = element;
    cover.reset();
    const next = new URL(sheetClosedAddress, window.location.origin);
    next.searchParams.set("edition", line.line.edition_id);
    if (ordinal !== null) next.searchParams.set("copy", String(ordinal));
    onNavigate(next.pathname + next.search, {
      overlay: true,
      preserveScroll: true,
    });
  };
  const selectedLine = model?.lines.find(
    (line) => line.line.edition_id === editionId
  );
  const validCopy =
    copy === null ||
    (/^[1-9][0-9]*$/.test(copy) &&
      Number.isSafeInteger(ordinal) &&
      selectedLine !== undefined &&
      BigInt(copy) <= selectedLine.quantity);
  const sheetLine = editionId && validCopy ? (selectedLine ?? null) : null;
  // The sheet line's card-type group, for its Move earlier and Move later.
  const sheetGroup = sheetLine
    ? model?.groups.find((group) =>
        group.lines.some(
          (line) => line.line.edition_id === sheetLine.line.edition_id
        )
      )
    : undefined;
  // Wait for the Deck read before rejecting a direct link. Later edits also invalidate removed copies. The sheet
  // closes as its close button does: a sheet this page pushed goes back to the Deck's own entry, so the next Back
  // leaves the Deck, and a direct link is replaced in place.
  useEffect(() => {
    if (
      load.kind === "ready" &&
      (editionId !== null || copy !== null) &&
      !sheetLine
    )
      onCloseCard(sheetClosedAddress);
  }, [load.kind, editionId, copy, sheetLine, sheetClosedAddress, onCloseCard]);
  // A change that failed while the copy sheet was open was explained inside it. When the sheet closes, the page's
  // banner takes focus, which brings it into view; a failure that arrives with the sheet already closed is scrolled to
  // if it would sit off screen (focus stays with the collector).
  const editBanner = useRef<HTMLDivElement>(null);
  // Each new notice is announced through one surface only: the copy sheet's own line when the sheet is open as the
  // notice arrives, else the banner. That is fixed for the notice's life, so opening or closing the sheet later never
  // makes the banner announce it again.
  const announcedBy = useRef<{ id: number; banner: boolean } | null>(null);
  if (edits.notice && announcedBy.current?.id !== edits.notice.id)
    announcedBy.current = { id: edits.notice.id, banner: sheetLine === null };
  const sheetNotice = useRef<{
    open: boolean;
    opened: typeof edits.notice;
    last: typeof edits.notice;
  }>({ open: false, opened: null, last: null });
  useEffect(() => {
    const was = sheetNotice.current;
    const notice = edits.notice;
    const banner = editBanner.current;
    if (sheetLine && !was.open) {
      sheetNotice.current = { open: true, opened: notice, last: notice };
      return;
    }
    sheetNotice.current = { ...was, open: sheetLine !== null, last: notice };
    if (sheetLine || !banner || !notice) return;
    if (was.open && notice !== was.opened) {
      (banner.querySelector("button") ?? banner).focus();
    } else if (!was.open && notice !== was.last) {
      banner.scrollIntoView?.({ block: "nearest" });
    }
  });
  // Let the history traversal finish closing the sheet before opening the Pick List.
  useEffect(() => {
    if (!sheetLine && pendingGather.current) {
      const edition = pendingGather.current;
      pendingGather.current = null;
      setGather({ edition });
    }
  }, [sheetLine]);

  const back = (
    <a
      href="/decks"
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onAllDecks();
      }}
      className="inline-flex h-control items-center gap-1 self-start rounded-control px-2 text-control font-medium text-text-muted no-underline hover:bg-surface-raised hover:text-text phone:h-control-phone"
    >
      <Icon icon={ChevronLeft} />
      All Decks
    </a>
  );

  // A new Deck shows the empty builder until its first read: before it exists, and while its create and first edits
  // land.
  const draft = startedNew && !detail && load.kind !== "missing";
  if (!draft && (!detail || !model))
    return (
      <main className="mx-auto box-border flex w-full min-w-0 max-w-7xl flex-col gap-4 px-7 py-6 phone:gap-2 phone:px-4 phone:py-2">
        {back}
        {load.kind === "missing" ? (
          <>
            <PageHeader title="Deck not found" />
            <p className="m-0 text-body text-text-muted">
              This Deck doesn't exist, or it was deleted.
            </p>
          </>
        ) : load.kind === "failed" ? (
          <>
            <PageHeader title="Deck unavailable" />
            <p role="status" className="m-0 text-body text-text-muted">
              {readNotice}
            </p>
            <Button className="self-start" onClick={() => void read()}>
              Retry
            </Button>
          </>
        ) : (
          <p
            role="status"
            data-page-loading=""
            className="m-0 text-body text-text-muted"
          >
            Loading Deck…
          </p>
        )}
      </main>
    );

  const deckTab = segmentId(idBase, "deck");
  // A new Deck that isn't saved yet has no read: it lists nothing, so Complete deck reads "Complete", disabled.
  const toGet = detail ? BigInt(detail.to_get) : 0n;
  const toGo = copiesToGo(model?.lines ?? []);
  const cheaper =
    cost?.kind === "cost" ? cost.cost.cheaper_versions : undefined;
  const applyCheaper = (lines: CheaperLine[]) =>
    edits.edit({
      deltas: switchDeltas(lines),
      moves: switchMoves(lines),
      names: new Map(
        lines.flatMap((line) => [
          [line.named.edition_id, line.named.name],
          [line.cheaper.edition_id, line.cheaper.name],
        ])
      ),
      message: switchedMessage(lines),
    });
  const deckList = detail && model && (
    <section
      ref={deckListRef}
      aria-labelledby={phone ? deckTab : `${idBase}-deck-list`}
      data-deck-drop="deck"
      className={`flex min-w-0 flex-col gap-4 rounded-panel${dropLook(drag.dragging, "deck")}`}
    >
      <CompetitionNotice warnings={detail.competition} lines={model.lines} />
      {/* The cost line, the strip's only paragraph of its own, sits at its end. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-panel border border-border bg-surface px-3 py-2 [&>p]:ml-auto">
        <div className="flex shrink-0 items-center gap-3">
          <p className="m-0 tabular-nums">
            <strong className="text-display font-semibold">
              {model.total}
            </strong>
            <span className="text-body text-text-muted">/60</span>
            <span className="sr-only"> cards</span>
          </p>
          <div
            aria-hidden="true"
            className="h-1 w-30 overflow-hidden rounded-round bg-border"
          >
            <div
              className="h-full bg-accent"
              style={{
                width: `${Math.min(100, (Number(model.total) / 60) * 100)}%`,
              }}
            />
          </div>
        </div>
        <TargetFormatControl
          value={changing ?? detail.target_format}
          result={changing ? null : targetResult}
          busy={changing !== null || edits.busy}
          onChange={(target) => void changeTarget(target)}
          onOpenResult={() => setResultsOpen(true)}
          resultRef={resultButton}
        />
        <DeckReadinessSummary
          lines={model.lines}
          toGet={load.kind === "ready" ? load.readinessToGet : undefined}
        />
        <DeckCostLine settled={cost} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id={`${idBase}-deck-list`}
          className="m-0 text-heading font-semibold"
        >
          Deck List
        </h2>
        <Segmented
          mode="choice"
          label="Deck List view"
          options={VIEWS}
          value={view}
          onChange={chooseView}
        />
      </div>
      <DeckListBody
        view={view}
        groups={model.groups}
        onOpen={(line, ordinal, element) => {
          setSheetSince(edits.feedback?.id ?? 0);
          open(line, ordinal, element);
        }}
        flagged={flagged}
        reorder={reorder}
        editing={{
          onRemove: (line) => {
            refocus.current = [line.line.edition_id];
            step(line.line.edition_id, line.line.name, -1n);
          },
          onStep: (line, delta) => {
            if (delta < 0n) refocus.current = [line.line.edition_id];
            step(line.line.edition_id, line.line.name, delta);
          },
          onDragStart: (line, event) =>
            drag.start(
              {
                from: "deck",
                editionId: line.line.edition_id,
                name: line.line.name,
              },
              event
            ),
        }}
      />
      {model.groups.length > 0 && (
        <p className="m-0 border-t border-border pt-2 text-caption text-text-subtle">
          Solid ✓: in this Deck · Dashed ↻: owned elsewhere · Faded $: not owned
        </p>
      )}
      <DeckSurplus rows={detail.surplus} view={view} onPutAway={putAway.open} />
      {putAway.dialog}
    </section>
  );
  // A new Deck's Deck List before its first read.
  const draftList = (
    <section
      ref={deckListRef}
      aria-labelledby={phone ? deckTab : `${idBase}-deck-list`}
      data-deck-drop="deck"
      className={`flex min-w-0 flex-col gap-4 rounded-panel${dropLook(drag.dragging, "deck")}`}
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-panel border border-border bg-surface px-3 py-2">
        <p className="m-0 tabular-nums">
          <strong className="text-display font-semibold">0</strong>
          <span className="text-body text-text-muted">/60</span>
          <span className="sr-only"> cards</span>
        </p>
        <p className="m-0 text-meta text-text-muted">
          Add cards from the Library to start
        </p>
      </div>
      <h2 id={`${idBase}-deck-list`} className="m-0 text-heading font-semibold">
        Deck List
      </h2>
      <p className="m-0 py-6 text-body text-text-muted">
        No cards on this Deck List yet.
      </p>
    </section>
  );
  // The library's format chip starts on the Deck's Target Format (#178).
  const library = (
    <DeckLibrary
      deckId={libraryDeck}
      headingId={`${idBase}-library`}
      targetFormat={detail?.target_format ?? "standard"}
      ownScroll={!phone}
      quantityOf={edits.quantityOf}
      onChange={(row, delta) => step(row.edition_id, row.name, delta)}
      feedback={edits.feedback}
      onDragStart={drag.start}
      dropClass={dropLook(drag.dragging, "library")}
    />
  );

  return (
    <main className="mx-auto box-border flex w-full min-w-0 max-w-7xl flex-col gap-4 px-7 py-6 phone:gap-2 phone:px-4 phone:py-2">
      {back}
      <div className="[&>div]:mb-0 phone:[&>div]:gap-2">
        <PageHeader
          titleField={
            <HeadingField
              label="Deck name"
              editLabel="Rename Deck"
              maxLength={120}
              placeholder="Name this deck"
              autoFocus={startedNew}
              {...rename.field}
              busy={rename.field.busy || creation.pending}
              // A new Deck's create still on its way, or waiting for Try again, keeps its name: Esc can't drop it.
              onRevert={creation.pending ? () => {} : rename.field.onRevert}
            >
              <SaveStatus state={saveState} />
            </HeadingField>
          }
          actions={
            <>
              <CompleteDeckButton
                ref={completeButton}
                toGo={toGo}
                onOpen={() => setCompleting(true)}
              />
              {detail && deckActions.actions}
            </>
          }
        />
      </div>
      {rename.status}
      {notice && (
        <p role="status" className="m-0 text-body text-warning">
          {notice}
        </p>
      )}
      {readFailed && (load.kind === "ready" || draft) && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 text-body text-warning"
        >
          <p className="m-0">{readNotice}</p>
          <Button onClick={() => void read()}>Retry</Button>
        </div>
      )}
      {creation.notice && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 text-body text-warning"
        >
          <p className="m-0">{creation.notice}</p>
          <Button onClick={creation.retry}>Try Again</Button>
        </div>
      )}
      {edits.notice && (
        <div
          ref={editBanner}
          tabIndex={-1}
          data-edit-banner
          role={announcedBy.current?.banner ? "alert" : undefined}
          className="flex flex-wrap items-center gap-3 text-body text-warning"
        >
          <p className="m-0">{edits.notice.text}</p>
          {edits.notice.retry && (
            <Button onClick={edits.notice.retry}>Try Again</Button>
          )}
        </div>
      )}
      {/* Keep both panes in the same tree: resizing must preserve panel state and in-flight commands. */}
      <div className="hidden phone:block">
        <Segmented
          label="Deck builder"
          idBase={idBase}
          panelId={`${idBase}-panel`}
          value={pane}
          onChange={setPane}
          options={[
            { value: "library", label: "Library" },
            {
              value: "deck",
              label: "Deck",
              count: `${model?.total ?? 0}/60`,
            },
          ]}
        />
      </div>
      <div
        role={phone ? "tabpanel" : undefined}
        id={`${idBase}-panel`}
        aria-labelledby={phone ? segmentId(idBase, pane) : undefined}
        className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(22rem,29rem)] items-start gap-6 compact:grid-cols-[minmax(0,1fr)_20rem] phone:block"
      >
        {/* Contents keeps the desktop grid items (including the sticky Library) in their original layout. */}
        <div
          className={`contents ${pane === "deck" ? "phone:block" : "phone:hidden"}`}
        >
          {deckList || draftList}
        </div>
        <div
          className={`contents ${pane === "library" ? "phone:block" : "phone:hidden"}`}
        >
          {library}
        </div>
      </div>
      {deckActions.dialogs}
      {id && detail && model && (
        <CompleteDeck
          open={completing}
          onClose={() => setCompleting(false)}
          returnFocus={completeButton}
          deckId={id}
          pins={`${detail.deck_list.revision}:${detail.owner_revision}:${detail.settings_revision}`}
          lines={model.lines}
          toGet={toGet}
          onGather={() => {
            // The panel closes first, so the Pick List's toast and Undo can be reached; the Pick List returns focus to
            // Complete deck.
            setCompleting(false);
            gatherOpener.current = completeButton.current;
            setGather({ edition: null });
          }}
          buy={deckActions.buyMissing}
          cheaper={
            <CheaperVersionsOffer
              cheaper={cheaper}
              busy={edits.busy}
              onReview={() => {
                // The panel closes first, so the review takes the page's history entry and Back closes it.
                setCompleting(false);
                setReviewingCheaper(true);
              }}
              onApply={applyCheaper}
            />
          }
          onWantList={onWantList}
        />
      )}
      <CheaperVersionsDialog
        open={reviewingCheaper}
        lines={pricedCheaper ?? lastCheaper}
        notice={cheaperNotice}
        returnFocus={completeButton}
        onClose={() => setReviewingCheaper(false)}
        onApply={(lines) => {
          setReviewingCheaper(false);
          applyCheaper(lines);
        }}
      />
      <CopySheet
        line={sheetLine}
        ordinal={ordinal}
        onClose={closeSheet}
        returnFocus={opener}
        editing={
          sheetLine
            ? {
                deckId: id!,
                quantity: edits.quantityOf(sheetLine.line.edition_id),
                unconfirmed: edits.uncertainOf(sheetLine.line.edition_id),
                onChange: (delta) => {
                  if (delta < 0n) refocus.current = [sheetLine.line.edition_id];
                  step(sheetLine.line.edition_id, sheetLine.line.name, delta);
                },
                onSwap: (row) => swap(sheetLine, row),
                cheapestEditionId:
                  cost?.kind === "cost"
                    ? (cost.cost.cheapest_versions.find(
                        (version) =>
                          version.edition_id === sheetLine.line.edition_id
                      )?.cheapest_edition_id ?? null)
                    : null,
                feedback: edits.feedback,
                notice: edits.notice,
                since: sheetSince,
                order: sheetGroup
                  ? { reorder, group: reorderGroup(sheetGroup) }
                  : undefined,
              }
            : undefined
        }
        cover={
          sheetLine
            ? {
                isCover: sheetLine.line.edition_id === coverId,
                busy: cover.busy,
                message: cover.messageFor(sheetLine.line.edition_id),
                onToggle: () => void cover.toggle(sheetLine.line.edition_id),
              }
            : undefined
        }
        onGather={(edition) => {
          // The sheet closes and the Pick List opens on its card; closing that returns focus to the copy.
          gatherOpener.current = opener.current;
          pendingGather.current = edition;
          closeSheet();
        }}
      />
      <GatherDialog
        open={gather !== null}
        deckId={id ?? ""}
        lines={model?.lines ?? []}
        focusEdition={gather?.edition ?? null}
        returnFocus={gatherOpener}
        onClose={() => setGather(null)}
        onConfirmed={(result) => {
          setGather(null);
          refreshCount();
          void gathered(result);
        }}
        onChanged={refreshCount}
      />
      {targetResult && detail && model && (
        <FormatResultsDialog
          open={resultsOpen}
          onClose={() => setResultsOpen(false)}
          returnFocus={resultButton}
          deckId={id!}
          targetFormat={detail.target_format}
          today={targetResult}
          disclaimer={detail.format_checks.disclaimer}
          lines={model.lines}
        />
      )}
      {/* A row dragged within the Deck List is a reorder, which its rows show; "−1" shows once it is over the Library. */}
      <DeckDragBadge
        dragging={reorder.drag && !drag.dragging?.over ? null : drag.dragging}
      />
    </main>
  );
}
