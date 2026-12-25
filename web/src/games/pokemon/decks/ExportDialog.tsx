import { useEffect, useState } from "react";
import { DeckLiveExport } from "../DeckLiveExport";
import { DeckMassEntryExport } from "../DeckMassEntryExport";
import type { DeckDetail } from "../decks_generated";
import type { MassEntryScope } from "../mass_entry_generated";
import { ExportContent } from "../../../exports/ExportContent";
import {
  MassEntryScopeChoice,
  WaitForCount,
} from "../../../exports/MassEntryScopeChoice";
import { Dialog } from "../../../ui/Dialog";
import { Segmented } from "../../../ui/Segmented";

export type ExportKind = "live" | "mass";
export type ExportStart = { kind: ExportKind; scope: MassEntryScope };

const KINDS = [
  { value: "live", label: "Pokémon TCG Live" },
  { value: "mass", label: "TCGplayer Mass Entry" },
] as const;

type Props = {
  /** Where the dialog opens, or null while it is closed: Export opens on Live, Buy missing on Mass Entry with
   * the cards not owned. */
  start: ExportStart | null;
  onClose: () => void;
  returnFocus: React.RefObject<HTMLElement | null>;
  detail: DeckDetail;
  countReady: boolean;
  /** An export named a newer revision than the page drew: the page reads the Deck again. */
  onStale: () => void;
};

/**
 * The deck builder's exports (#181), in one dialog: Pokémon TCG Live (the whole Deck List) and TCGplayer Mass Entry,
 * either the copies you don't own or the whole Deck List. Export opens it on Live; Buy missing opens it on Mass Entry
 * with the copies you don't own. Both exports read the Deck List, so their checks are its own basic checks, and a
 * prepared export is discarded when the inventory or the Deck List moves on.
 *
 * Escape inside the TCGplayer confirmation closes only that confirmation, never the dialog.
 */
export function ExportDialog({
  start,
  onClose,
  returnFocus,
  detail,
  countReady,
  onStale,
}: Props) {
  const [kind, setKind] = useState<ExportKind>("live");
  const [scope, setScope] = useState<MassEntryScope>("not_owned");
  useEffect(() => {
    if (!start) return;
    setKind(start.kind);
    setScope(start.scope);
  }, [start]);

  // The copies the Deck List still needs under the Want List counting setting (#208): what the not-owned scope sends.
  const toGet = detail.to_get;
  const listChecks = detail.deck_list_checks;
  const revisions = {
    deckId: detail.deck.id,
    ownerRevision: detail.owner_revision,
    deckListRevision: detail.deck_list.revision,
    onStale,
  };

  return (
    <Dialog
      open={start !== null}
      onClose={onClose}
      title="Export"
      closeLabel="Close export"
      size="wide"
      returnFocus={returnFocus}
      bodyClassName="flex flex-col gap-4"
      history
    >
      <p className="m-0 text-meta text-text-muted wrap-anywhere">
        {detail.deck.name}
      </p>
      <Segmented
        mode="choice"
        label="Export to"
        options={KINDS}
        value={kind}
        onChange={setKind}
      />
      {kind === "mass" && (
        <MassEntryScopeChoice
          scope={scope}
          onScope={setScope}
          notOwned={countReady ? toGet : null}
          total={listChecks.total}
        />
      )}
      <ExportContent>
        {kind === "live" ? (
          <DeckLiveExport {...revisions} checks={listChecks} />
        ) : scope === "not_owned" && !countReady ? (
          <WaitForCount />
        ) : scope === "not_owned" ? (
          <DeckMassEntryExport
            key="not_owned"
            {...revisions}
            scope="not_owned"
            settingsRevision={detail.settings_revision}
            // Only the copies to buy: no size warning, and empty when every card is owned.
            checks={{
              ...listChecks,
              total: toGet,
              size_status: "complete",
              shortage: "0",
              excess: "0",
            }}
            emptyMessage="You own every card on this Deck List."
          />
        ) : (
          <DeckMassEntryExport
            key="deck_list"
            {...revisions}
            scope="deck_list"
            checks={listChecks}
          />
        )}
      </ExportContent>
    </Dialog>
  );
}
