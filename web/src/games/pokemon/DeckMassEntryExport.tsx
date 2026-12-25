import { MassEntryPanel } from "../../exports/MassEntryPanel";
import {
  DECK_CHANGED,
  usePreparedExport,
} from "../../exports/usePreparedExport";
import type { DeckExportProps } from "./DeckLiveExport";
import {
  getMassEntryExport,
  massEntryDownloadHref,
  type MassEntryScope,
} from "./mass_entry_generated";

export function DeckMassEntryExport({
  deckId,
  ownerRevision,
  checks,
  deckListRevision,
  onStale,
  scope = "not_owned",
  emptyMessage,
  settingsRevision,
}: DeckExportProps & {
  /** Which copies: the ones not owned (the default, Buy missing) or the whole Deck List (#181). */
  scope?: MassEntryScope;
  emptyMessage?: string;
  /** The settings revision the page drew (#208): the not-owned copies follow the Want List counting setting, which
   * moves neither revision above, so a result read under another setting is discarded too. */
  settingsRevision?: number;
}) {
  // An inventory, Deck List or counting change makes a prepared export untrustworthy.
  const { view, notice, busy, prepare } = usePreparedExport({
    load: (signal) => getMassEntryExport(deckId, signal, scope),
    matches: (result) =>
      result.owner_revision === ownerRevision &&
      (deckListRevision === undefined ||
        result.deck_list_revision === deckListRevision) &&
      (settingsRevision === undefined ||
        result.settings_revision == null ||
        result.settings_revision === settingsRevision),
    changed: DECK_CHANGED,
    onStale,
  });

  return (
    <MassEntryPanel
      checks={checks}
      busy={busy}
      onPrepare={prepare}
      view={view}
      downloadHref={
        view?.status === "text"
          ? massEntryDownloadHref(
              deckId,
              view.owner_revision,
              scope,
              deckListRevision === undefined
                ? undefined
                : view.deck_list_revision,
              settingsRevision === undefined
                ? undefined
                : view.settings_revision
            )
          : undefined
      }
      notice={notice}
      emptyMessage={emptyMessage}
    />
  );
}
