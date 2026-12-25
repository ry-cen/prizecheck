import { MassEntryPanel } from "../../../exports/MassEntryPanel";
import {
  WANT_LIST_CHANGED,
  usePreparedExport,
} from "../../../exports/usePreparedExport";
import {
  WantListBuyDialog,
  nothingToBuy,
} from "../../../exports/WantListBuyDialog";
import type { WantList } from "../want_list_generated";
import {
  getWantListMassEntry,
  wantListMassEntryDownloadHref,
  type WantListMassEntryView,
} from "../want_list_cost_generated";

/** Whether a prepared export belongs to the Want List answer on the page. */
function answers(view: WantListMassEntryView, list: WantList): boolean {
  return (
    view.deck_id === list.deck_id &&
    view.want_list_counting === list.want_list_counting &&
    view.settings_revision === list.settings_revision &&
    view.owner_revision === list.owner_revision &&
    view.deck_lists_digest === list.deck_lists_digest
  );
}

type Props = {
  /** The Want List answer the page shows. */
  list: WantList;
  /** An export named another state than the page shows: the page reads the Want List again. */
  onChanged: () => void;
};

/**
 * **Buy on TCGplayer** on the Want List (decklist import #210): a dialog with the TCGplayer Mass Entry export of exactly
 * what the page shows under the counting setting, the combined total or one Deck's needs, prepared as it opens. The
 * panel is the deck builder's (MassEntryPanel), so the link, the text, the coverage reasons and the less-specific
 * wording are the same. A prepared export for another state is discarded and the page reads the Want List again.
 */
export function WantListBuy({ list, onChanged }: Props) {
  const scoped = list.deck_id
    ? (list.decks.find((deck) => deck.id === list.deck_id)?.name ?? null)
    : null;
  return (
    <WantListBuyDialog
      scoped={scoped}
      toGet={list.to_get}
      counting={list.want_list_counting}
    >
      <WantListMassEntry list={list} scoped={scoped} onChanged={onChanged} />
    </WantListBuyDialog>
  );
}

function WantListMassEntry({
  list,
  scoped,
  onChanged,
}: Props & { scoped: string | null }) {
  // A new Want List answer (a Swap, a reload) discards an export prepared for another state.
  const { view, notice, busy, prepare } = usePreparedExport({
    load: (signal) => getWantListMassEntry(list.deck_id, signal),
    matches: (result) => answers(result, list),
    changed: WANT_LIST_CHANGED,
    onStale: onChanged,
    autoPrepare: true,
  });

  return (
    <MassEntryPanel
      checks={{
        total: list.to_get,
        disclaimer:
          "Estimated costs on the Want List are market prices in USD and exclude shipping and taxes.",
      }}
      subject="these cards"
      deckWording={scoped ? "Deck" : "Decks"}
      busy={busy}
      onPrepare={prepare}
      view={view}
      downloadHref={
        view?.status === "text"
          ? wantListMassEntryDownloadHref(view)
          : undefined
      }
      notice={notice}
      emptyMessage={nothingToBuy(scoped)}
    />
  );
}
