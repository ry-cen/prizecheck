import { MassEntryPanel } from "../../exports/MassEntryPanel";
import {
  WANT_LIST_CHANGED,
  usePreparedExport,
} from "../../exports/usePreparedExport";
import {
  WANT_LIST_COST_NOTE,
  WantListBuyDialog,
  nothingToBuy,
} from "../../exports/WantListBuyDialog";
import type { DeckWants, WantList } from "./decks";

type Props = {
  wants: DeckWants;
  /** The Want List answer the page shows. */
  list: WantList;
  /** The Deck it is scoped to, by name, or null for every Deck. */
  scoped: string | null;
  /** An export named another state than the page shows: the page reads the Want List again. */
  onChanged: () => void;
};

/** **Buy on TCGplayer** on the Want List, as Pokémon's: a TCGplayer Mass Entry export of exactly what the page shows. */
export function WantListBuy(props: Props) {
  const { list, scoped } = props;
  return (
    <WantListBuyDialog
      scoped={scoped}
      toGet={list.toGet}
      counting={list.counting}
    >
      <WantListMassEntry {...props} />
    </WantListBuyDialog>
  );
}

function WantListMassEntry({ wants, list, scoped, onChanged }: Props) {
  const { view, notice, busy, prepare } = usePreparedExport({
    load: (signal) => wants.buyWantList(list.deckId, signal),
    matches: (buy) =>
      buy.deckId === list.deckId &&
      buy.ownerRevision === list.ownerRevision &&
      buy.settingsRevision === list.settingsRevision &&
      buy.listsDigest === list.listsDigest,
    changed: WANT_LIST_CHANGED,
    onStale: onChanged,
    autoPrepare: true,
  });
  return (
    <MassEntryPanel
      checks={{ total: list.toGet, disclaimer: WANT_LIST_COST_NOTE }}
      subject="these cards"
      deckWording={scoped ? "Deck" : "Decks"}
      busy={busy}
      onPrepare={prepare}
      view={view?.main.view ?? null}
      downloadHref={view?.main.downloadHref}
      foil={view?.foil}
      notice={notice}
      emptyMessage={nothingToBuy(scoped)}
    />
  );
}
