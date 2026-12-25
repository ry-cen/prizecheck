import { useState, type RefObject } from "react";
import { ExportContent } from "../../exports/ExportContent";
import { MassEntryPanel } from "../../exports/MassEntryPanel";
import {
  MassEntryScopeChoice,
  WaitForCount,
  type MassEntryScope,
} from "../../exports/MassEntryScopeChoice";
import {
  DECK_CHANGED,
  usePreparedExport,
} from "../../exports/usePreparedExport";
import { DeckNeedStatus } from "../../ui/CompleteDeck";
import { Dialog } from "../../ui/Dialog";
import { Segmented } from "../../ui/Segmented";
import type { DeckLists } from "./decklist";
import { DecklistText } from "./DecklistDialogs";
import type { DeckNeeds } from "./deckNeeds";
import type { DeckDetail, DeckWants } from "./decks";
import { sum, ZERO, type Quantity } from "./quantity";

export type ExportKind = "text" | "mass";

type Props = {
  detail: DeckDetail;
  decklists?: DeckLists;
  wants?: DeckWants;
  needs: DeckNeeds;
  /** The copies the Deck still needs, or null while the page doesn't know them. */
  toGet: Quantity | null;
  /** An export named a newer state than the page's: the page reads the Deck and what it needs again. */
  onStale: () => void;
};

/**
 * The deck builder's exports in one dialog, as Pokémon's: the Deck List as text, and TCGplayer Mass Entry with the
 * copies the Deck still needs or its whole Deck List. Export opens it on the text; Buy Missing on Mass Entry.
 */
export function ExportDialog({
  start,
  onClose,
  returnFocus,
  ...props
}: Props & {
  /** What the dialog opens on, or null while it is closed. */
  start: ExportKind | null;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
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
      {start && <Exports start={start} {...props} />}
    </Dialog>
  );
}

function Exports({
  start,
  detail,
  decklists,
  wants,
  needs,
  toGet,
  onStale,
}: Props & { start: ExportKind }) {
  const [kind, setKind] = useState(start);
  const [scope, setScope] = useState<MassEntryScope>("not_owned");
  const total = sum(detail.lines.map((line) => line.quantity));
  return (
    <>
      <p className="m-0 text-meta text-text-muted wrap-anywhere">
        {detail.location.name}
      </p>
      {decklists && wants && (
        <Segmented
          mode="choice"
          label="Export to"
          options={[
            { value: "text", label: "Deck List Text" },
            { value: "mass", label: "TCGplayer Mass Entry" },
          ]}
          value={kind}
          onChange={setKind}
        />
      )}
      {kind === "text"
        ? decklists && (
            <DecklistText
              decklists={decklists}
              deckId={detail.location.id}
              name={detail.location.name}
            />
          )
        : wants && (
            <>
              <MassEntryScopeChoice
                scope={scope}
                onScope={setScope}
                notOwned={toGet}
                total={total}
              />
              {scope === "not_owned" && needs.failed ? (
                <DeckNeedStatus failed onRetry={needs.retry} />
              ) : (
                <ExportContent>
                  {scope === "not_owned" && toGet === null ? (
                    <WaitForCount />
                  ) : (
                    <DeckMassEntry
                      key={scope}
                      wants={wants}
                      detail={detail}
                      scope={scope}
                      total={scope === "not_owned" ? (toGet ?? ZERO) : total}
                      settingsRevision={needs.list?.settingsRevision}
                      onStale={onStale}
                    />
                  )}
                </ExportContent>
              )}
            </>
          )}
    </>
  );
}

function DeckMassEntry({
  wants,
  detail,
  scope,
  total,
  settingsRevision,
  onStale,
}: {
  wants: DeckWants;
  detail: DeckDetail;
  scope: MassEntryScope;
  total: Quantity;
  /** The settings revision `total` was counted at; the whole Deck List doesn't follow the setting. */
  settingsRevision: number | undefined;
  onStale: () => void;
}) {
  const { view, notice, busy, prepare } = usePreparedExport({
    load: (signal) => wants.buyDeck(detail.location.id, scope, signal),
    matches: (buy) =>
      buy.ownerRevision === detail.ownerRevision &&
      buy.listRevision === detail.listRevision &&
      (scope === "deck_list" || buy.settingsRevision === settingsRevision),
    changed: DECK_CHANGED,
    onStale,
  });
  return (
    <MassEntryPanel
      checks={{ total }}
      busy={busy}
      onPrepare={prepare}
      view={view?.main.view ?? null}
      downloadHref={view?.main.downloadHref}
      foil={view?.foil}
      notice={notice}
      emptyMessage={
        scope === "not_owned"
          ? "You own every card on this Deck List."
          : undefined
      }
    />
  );
}
