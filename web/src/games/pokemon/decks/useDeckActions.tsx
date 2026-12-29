import { useRef, useState, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import type { DeckDetail } from "../decks_generated";
import type { FormatCheck } from "../format_checks_generated";
import { Button } from "../../../ui/Button";
import { BuyMissingButton } from "../../../ui/CompleteDeck";
import { Icon } from "../../../ui/Icon";
import { MORE_BUTTON, Menu, type MenuItem } from "../../../ui/Menu";
import { useToast } from "../../../ui/Toast";
import { DeleteDeckDialog } from "./DeleteDeckDialog";
import { ExportDialog, type ExportStart } from "./ExportDialog";
import { publicationClient } from "../publicationClient";
import { revokeUnfinished } from "../../../publications/publication";
import { publishBlock, usePublication } from "./publication";
import { PublishDialog } from "../../../publications/PublishDialog";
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
 *   its publication can be unlisted or revoked whatever the result; inside, Republish carries the reason. One whose
 *   revoke hasn't finished shows "Finish Revoking…" instead, always enabled too.
 * - **Delete Deck…** asks for the Deck's name, and says a published Deck's public link will stop working; a deleted
 *   Deck returns to the index with a toast.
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
  const revoking =
    publication.kind === "ready" && revokeUnfinished(publication.status);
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
      label: published
        ? `Published · v${published.version}`
        : revoking
          ? "Finish Revoking…"
          : "Publish…",
      disabled: !published && !revoking && blocked !== null,
      description: (!published && !revoking && blocked) || undefined,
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
    <BuyMissingButton
      ready={countReady}
      toGet={toGet}
      onBuy={(button) => {
        exportOpener.current = onBuy?.() ?? button;
        setExporting({ kind: "mass", scope: "not_owned" });
      }}
    />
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
        client={publicationClient}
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
        onCheckPublished={reload}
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
