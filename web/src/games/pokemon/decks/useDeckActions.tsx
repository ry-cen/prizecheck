import { useId, useRef, useState, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import type { DeckDetail } from "../decks_generated";
import type { FormatCheck } from "../format_checks_generated";
import { Button } from "../../../ui/Button";
import { Icon } from "../../../ui/Icon";
import { MORE_BUTTON, Menu, type MenuItem } from "../../../ui/Menu";
import { useToast } from "../../../ui/Toast";
import { DeleteDeckDialog } from "./DeleteDeckDialog";
import { ExportDialog, type ExportStart } from "./ExportDialog";
import { publishBlock, usePublication } from "./publication";
import { PublishDialog } from "./PublishDialog";
import type { TargetFormat } from "./targetFormat";

type Options = {
  deckId: string;
  /** The Deck as last read, or null before the first read. */
  detail: DeckDetail | null;
  /** No Deck List edit is pending, and a full Deck read supplied the missing count. */
  countReady: boolean;
  /** The Target Format's result as of today, or null while a Target Format change is in flight. */
  result: FormatCheck | null;
  /** The Target Format shown (a change in flight shows the one it asks for). */
  target: TargetFormat;
  /** Reads the Deck again. */
  read: () => void;
  /** Back to the Decks index, after a delete. */
  onAllDecks: () => void;
  /** Opens Import, which replaces the Deck List (/decks/<id>/replace, #215). */
  onReplaceList: () => void;
  /** Opens the Want List scoped to this Deck. */
  onWantList: () => void;
  /** A phone: Import and Export move into the ⋯ menu. */
  phone: boolean;
  /** Buy missing was pressed (in the Complete deck panel, which this closes): gives where its export returns focus. */
  onBuy?: () => HTMLElement | null;
};

const plural = (count: string) =>
  `${count} ${count === "1" ? "card" : "cards"}`;

/**
 * The deck builder's header actions (#181, #875): Import (#215) and Export beside a ⋯ menu with Publish, Open in Want
 * List and Delete Deck… (on a phone Import and Export move into the menu too), Buy missing for the Complete deck panel
 * (#877), and their three dialogs.
 *
 * - **Import** opens the import on this Deck, to paste a new list over its Deck List.
 * - **Export** opens the export dialog on Pokémon TCG Live; **Buy missing** on TCGplayer Mass Entry with the copies
 *   not owned (disabled when every copy is owned).
 * - **Publish…** is disabled, with its reason under it in the menu, while the Deck has no publication and its Target
 *   Format result isn't legal (ADR 0011). A Deck that is published shows "Published · vN" instead, always enabled, so
 *   its publication can be unlisted or revoked whatever the result; inside, Republish carries the reason.
 * - **Delete Deck…** asks for the Deck's name; a deleted Deck returns to the index with a toast.
 */
export function useDeckActions({
  deckId,
  detail,
  countReady,
  result,
  target,
  read,
  onAllDecks,
  onReplaceList,
  onWantList,
  phone,
  onBuy,
}: Options) {
  const idBase = useId();
  const kit = useToast();
  const { read: publication, reload } = usePublication(deckId);
  const [exporting, setExporting] = useState<ExportStart | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const exportOpener = useRef<HTMLElement | null>(null);
  // The ⋯ trigger, which has focus when a menu item runs: its dialogs give focus back to it.
  const menuOpener = useRef<HTMLElement | null>(null);
  const fromMenu = (open: () => void) => () => {
    menuOpener.current = document.activeElement as HTMLElement | null;
    open();
  };

  const blocked = publishBlock(target, result);
  const published =
    publication.kind === "ready" && publication.status.token
      ? publication.status
      : null;
  const countReasonId = `${idBase}-missing-count-reason`;
  // The copies Buy missing sends: the Deck's need under the Want List counting setting (#208), not `not_owned`.
  const toGet = detail ? BigInt(detail.to_get) : 0n;

  const startExport = () => setExporting({ kind: "live", scope: "not_owned" });
  const items: MenuItem[] = [
    ...(phone
      ? [
          { label: "Import", onSelect: onReplaceList },
          {
            label: "Export",
            onSelect: () => {
              exportOpener.current = document.activeElement as HTMLElement;
              startExport();
            },
          },
        ]
      : []),
    {
      label: published ? `Published · v${published.version}` : "Publish…",
      disabled: !published && blocked !== null,
      description: (!published && blocked) || undefined,
      onSelect: fromMenu(() => setPublishing(true)),
    },
    { label: "Open in Want List", onSelect: onWantList },
    {
      label: "Delete Deck…",
      tone: "danger",
      onSelect: fromMenu(() => setDeleting(true)),
    },
  ];
  const actions: ReactNode = detail && (
    <>
      <Button
        variant="secondary"
        className="phone:hidden"
        onClick={onReplaceList}
      >
        Import
      </Button>
      <Button
        variant="secondary"
        className="phone:hidden"
        onClick={(event) => {
          exportOpener.current = event.currentTarget;
          startExport();
        }}
      >
        Export
      </Button>
      <Menu
        label="More Deck actions"
        trigger={<Icon icon={Ellipsis} />}
        triggerClassName={MORE_BUTTON}
        items={items}
      />
    </>
  );

  const buyMissing: ReactNode = (
    <>
      <Button
        disabled={!countReady || toGet === 0n}
        aria-describedby={!countReady ? countReasonId : undefined}
        onClick={(event) => {
          exportOpener.current = onBuy?.() ?? event.currentTarget;
          setExporting({ kind: "mass", scope: "not_owned" });
        }}
      >
        Buy Missing
      </Button>
      {!countReady && (
        <span
          id={countReasonId}
          className="order-last basis-full text-meta text-text-muted"
        >
          Wait for this Deck's missing count.
        </span>
      )}
    </>
  );

  const dialogs: ReactNode = detail && (
    <>
      <ExportDialog
        start={exporting}
        onClose={() => setExporting(null)}
        returnFocus={exportOpener}
        detail={detail}
        countReady={countReady}
        onStale={read}
      />
      <PublishDialog
        open={publishing}
        onClose={() => setPublishing(false)}
        returnFocus={menuOpener}
        deckId={deckId}
        publication={publication}
        onReload={reload}
        blocked={blocked}
        onNotLegal={read}
      />
      <DeleteDeckDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        returnFocus={menuOpener}
        deck={detail.deck}
        copies={detail.checks.total}
        onChanged={read}
        onDeleted={(deleted) => {
          setDeleting(false);
          kit.show({
            message:
              deleted.copy_count === "0"
                ? `Deleted ${detail.deck.name}.`
                : `Deleted ${detail.deck.name}. ${plural(deleted.copy_count)} moved to Unsorted.`,
          });
          onAllDecks();
        }}
      />
    </>
  );

  return { actions, buyMissing, dialogs };
}
