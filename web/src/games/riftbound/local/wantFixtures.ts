import type { MassEntryList } from "../../../exports/MassEntryPanel";
import { place, type Edition } from "../catalog";
import type { DeckWants, WantCard, WantLine, WantSection } from "../decks";
import { quantity, sum, ZERO, type Quantity } from "../quantity";
import { wantListPins } from "../wantListCost";
import {
  collectionFixtureStore,
  type CollectionScenario,
} from "./collectionFixtures";
import { deckListHeaders } from "./deckListFixtures";
import { editions } from "./fixtures";
import {
  answerPrices,
  figure,
  priceEach,
  type PriceScenario,
} from "./priceFixtures";

const card = (edition: Edition): WantCard => ({
  editionId: edition.id,
  name: edition.name,
  place: `${place(edition)} · ${edition.finish}`,
  art: edition.art,
});

/** One list of `needs`, as a link TCGplayer wouldn't know: these cards aren't real. */
const buyList = (needs: { copies: Quantity }[]) => {
  const view: MassEntryList = {
    status: needs.length ? "link" : "empty",
    url: needs.length ? "https://www.tcgplayer.com/massentry" : null,
    fallback_reason: null,
    text: null,
    byte_length: 0,
    line_count: needs.length,
    less_specific_count: 0,
    total_copies: sum(needs.map((need) => need.copies)),
  };
  return { view };
};
/** Main and Foil lists, split as the API splits them: a Foil whose card also comes in Standard buys as Foil. */
function buyLists(needs: { edition: Edition; copies: Quantity }[]) {
  const isFoil = ({ edition }: { edition: Edition }) =>
    edition.finish === "Foil" &&
    editions.some(
      (other) =>
        other.printingId === edition.printingId && other.finish === "Standard"
    );
  const foil = needs.filter(isFoil);
  return {
    main: buyList(needs.filter((need) => !isFoil(need))),
    foil: foil.length ? buyList(foil) : null,
  };
}

/** What the fixture Decks need, each spare copy counting toward the oldest Deck that wants it. No Gather, Put Away or
 * versions to switch to: those are the connected Decks'. */
export function wantsFixture(
  owner: "a" | "b",
  scenario: CollectionScenario = "normal",
  prices: PriceScenario = "normal"
): DeckWants {
  const store = collectionFixtureStore(owner, scenario);
  const headers = deckListHeaders(store);
  const decks = () => store.locations.filter((node) => node.kind === "deck");
  const copies = (editionId: string, where: (locationId: string) => boolean) =>
    store.rows
      .filter((row) => row.edition.id === editionId && where(row.locationId))
      .reduce((total, row) => total + BigInt(row.quantity), 0n);
  function read(deckId: string | null) {
    const deckIds = new Set(decks().map((deck) => deck.id));
    const taken = new Map<string, bigint>();
    const needed: { deckId: string; edition: Edition; copies: Quantity }[] = [];
    const sections = decks().map((deck): WantSection => {
      const { revision, lines } = headers.get(deck.id)!;
      const wanted = lines.flatMap((line): WantLine[] => {
        const { id } = line.edition;
        const listed = BigInt(line.quantity);
        const held = copies(id, (location) => location === deck.id);
        const loose = copies(id, (location) => !deckIds.has(location));
        const missing = listed > held ? listed - held : 0n;
        const free = loose - (taken.get(id) ?? 0n);
        const spare = missing < free ? missing : free;
        taken.set(id, (taken.get(id) ?? 0n) + spare);
        const need = quantity(missing - spare);
        if (need === ZERO) return [];
        needed.push({ deckId: deck.id, edition: line.edition, copies: need });
        return [
          {
            ...card(line.edition),
            quantity: line.quantity,
            need,
            held: quantity(held),
            spare: quantity(spare),
            countedFrom: [],
            owned: quantity(copies(id, () => true)),
            versions: [],
          },
        ];
      });
      return {
        deckId: deck.id,
        name: deck.name,
        listRevision: revision,
        toGet: sum(wanted.map((line) => line.need)),
        lines: wanted,
      };
    });
    const shown = needed.filter((need) => !deckId || need.deckId === deckId);
    const combined = [...new Set(shown.map((need) => need.edition.id))].map(
      (id) => {
        const rows = shown.filter((need) => need.edition.id === id);
        return {
          edition: rows[0].edition,
          copies: sum(rows.map((row) => row.copies)),
          decks: rows.map((row) => ({ deckId: row.deckId, need: row.copies })),
        };
      }
    );
    return {
      sections: sections.filter((each) => !deckId || each.deckId === deckId),
      combined,
      state: {
        ownerRevision: store.revision,
        settingsRevision: 1,
        listsDigest: decks()
          .filter((deck) => !deckId || deck.id === deckId)
          .map((deck) => `${deck.id}:${headers.get(deck.id)!.revision}`)
          .join(),
      },
    };
  }
  const notHere = () =>
    Promise.reject(new Error("The fixture Decks have no Gather or Put Away."));
  const counting = "all_at_once";
  const costs = (needs: { editionId: string; need: Quantity }[]) =>
    figure(needs.map(({ editionId, need: copies }) => ({ editionId, copies })));
  return {
    owner,
    wantListCost: (deckId, signal) =>
      answerPrices(prices, signal, () => {
        const { sections, combined, state } = read(deckId);
        const rows = combined.map(({ edition, copies }) => ({
          editionId: edition.id,
          need: copies,
        }));
        return {
          ...wantListPins({ ...state, deckId, counting }),
          total: costs(rows),
          sections: sections.map((section) => ({
            deck_id: section.deckId,
            cost: costs(section.lines),
            lines: section.lines.map((line) => ({
              edition_id: line.editionId,
              price_each: priceEach(line.editionId),
              cost: costs([line]),
            })),
          })),
          combined: rows.map((row) => ({
            edition_id: row.editionId,
            cost: costs([row]),
          })),
        };
      }),
    async wantList(deckId) {
      if (deckId && !headers.has(deckId)) return null;
      const { sections, combined, state } = read(deckId);
      return {
        counting,
        deckId,
        decks: decks().map(({ id, name }) => ({ id, name })),
        sections,
        combined: combined.map(({ edition, copies: need, decks }) => ({
          ...card(edition),
          need,
          decks,
        })),
        toGet: sum(sections.map((section) => section.toGet)),
        ...state,
      };
    },
    async buyDeck(deckId, scope) {
      const { combined, state } = read(deckId);
      const { revision, lines } = headers.get(deckId)!;
      return {
        ...buyLists(
          scope === "not_owned"
            ? combined
            : lines.map((line) => ({
                edition: line.edition,
                copies: line.quantity,
              }))
        ),
        ownerRevision: state.ownerRevision,
        settingsRevision: state.settingsRevision,
        listRevision: revision,
      };
    },
    async buyWantList(deckId) {
      const { combined, state } = read(deckId);
      return { ...buyLists(combined), ...state, deckId };
    },
    pickList: async (deckId) => ({
      listRevision: headers.get(deckId)!.revision,
      rows: [],
    }),
    gather: notHere,
    surplus: async () => [],
    putAway: notHere,
    earlierPutAway: notHere,
  };
}
