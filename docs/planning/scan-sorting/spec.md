# Scan sorting

**Status:** draft, waiting on the owner's answers to [Open questions](#open-questions), 2026-12-05

**Builds on:** [Card scanner spec](../card-scanner/spec.md), [Collection import spec](../collection-import/spec.md), [collector workspace spec](../collector-workspace/spec.md), [ADR 0005](../../adr/0005-collector-workspace-multi-source-direction.md), [ADR 0009](../../adr/0009-deck-list-is-part-of-the-deck.md), [ADR 0014](../../adr/0014-collection-import-in-scope.md)

## Problem statement

A new collector usually arrives with a box of cards in no order. Today they scan it with the Card Scanner, and every card lands in one Location, Unsorted by default. After 1,500 cards, Unsorted holds 1,500 cards and the box on the table is still in no order. To organise, the collector then sorts twice: once in the app, moving cards out of Unsorted group by group, and once by hand, picking the same cards out of the box.

They also start with no structure. The only Location is Unsorted, and nothing suggests what a sorted collection could look like. The empty Collection offers **Import from another tracker** and nothing else.

## Solution

Scan sorting lets the collector sort a box in one pass, in the app and on the table at the same time. It ships in three stages. Each stage is useful on its own, and each builds a piece the next stage needs.

1. **Starter Locations.** The collector creates a ready-made Location tree in one step, such as a binder, a bulk box, a trade binder and a place for cards their Decks need.
2. **Sort Unsorted.** The collector picks a Sorting Setup, such as "Decks first, then spares, then by set". PrizeCheck shows which Pile each card in Unsorted belongs to and moves every Pile to its Location in one step, with one Undo.
3. **Sort while scanning.** The collector picks a Sorting Setup before scanning. Each time a card is recognised, the scanner shows that card's Pile in large type with its own colour and tone, so the collector can drop the card on the right pile without reading the screen. On confirm, each Pile's cards go to that Pile's Location.

Stage 1 gives the Piles somewhere to go. Stage 2 builds the Sorting Setup, the rule that picks a Pile, and the write that sends cards to several Locations. Stage 3 runs the same rule on each card as it is scanned.

## Terms

These terms are new. They go into `CONTEXT.md` when the owner approves this spec, as [domain.md](../../agents/domain.md) asks. **Card Scan** and **Scan Tray** change too. See [Conflicts with earlier decisions](#conflicts-with-earlier-decisions).

**Sorting Setup**:
An ordered list of Piles that divides cards. Each copy goes to the first Pile whose condition it meets. The last Pile always matches every copy.
_Avoid_: Rule set, filter, sort order

**Pile**:
One step of a Sorting Setup: a condition, a mark the scanner shows, and where its copies go. A Pile sends copies to one Storage Leaf, except a set Pile, which sends each set's copies to its own Storage Leaf under one parent. On the table, a Pile is the stack the collector puts those cards on.
_Avoid_: Bin, bucket, group

**Starter Locations**:
A ready-made Location tree that a collector creates in one step and can rename before creating.
_Avoid_: Template folder, default Locations

## User stories

### Stage 1: Starter Locations

1. As a collector with an empty Collection, I want to choose a set of Starter Locations, so that I have places to sort cards into before I scan or import.
2. As a collector, I want to see the tree before it is created, rename any Location in it and untick any I don't want, so that the result matches my shelves.
3. As a collector, I want the trade binder in a Starter Locations set to be For trade from the start, so that my spare cards show up in Trades as soon as I sort them there.
4. As a collector who already has some Locations, I want **Add starter Locations** in the Locations sidebar, so that I can add a set later.
5. As a collector, I want a Starter Location whose name matches an existing sibling to use that Location, not fail, so that adding a set twice changes nothing.

### Stage 2: Sort Unsorted

6. As a collector with cards in Unsorted, I want **Sort Unsorted** to show which Pile each card belongs to under a Sorting Setup I choose, so that I don't sort hundreds of cards by hand.
7. As a collector, I want ready-made Sorting Setups, so that I can sort without building rules. See [Ready-made Sorting Setups](#ready-made-sorting-setups).
8. As a collector, I want to see every Pile with its card count, a few card images and its Location before anything moves, so that I know the result.
9. As a collector, I want to change a Pile's Location, or create a new Location for it in place, so that the Piles fit my tree.
10. As a collector, I want to untick a Pile, so that its cards stay where they are.
11. As a collector, I want **Sort N cards** to move every Pile in one step, and one Undo to put every card back, so that a wrong choice costs one tap.
12. As a collector who chose a set Pile, I want a Location for each set created under a parent I choose, named after the set, so that my binder pages match the app.
13. As a collector whose Decks need some of the cards, I want those cards in their own Pile and a link to the Pick List after the sort, so that I can put them in their Decks next.
14. As a collector, I want to sort any Location that holds cards and isn't a Deck, not only Unsorted, so that I can sort a bulk box later the same way.

### Stage 3: Sort while scanning

15. As a collector, I want to choose a Sorting Setup, or none, before I scan, so that scanning without sorting works as it does today.
16. As a collector, I want the scanner to show the Pile mark of each recognised card in large type with the Pile's colour, so that I can read it at arm's length while my hands hold cards.
17. As a collector, I want each Pile to play its own tone when the lock sound is on, so that I can sort without looking at the screen.
18. As a collector who adds copies with the stepper, I want those copies sorted too, so that the fifth copy of a card goes to the spares Pile when the setup says so.
19. As a collector, I want the tray grouped by Pile, and a way to move a row to another Pile, so that I can fix a card I put on the wrong stack.
20. As a collector, I want **Add N cards to M Locations** to add every row in one step and land on the Collection with a toast, so that I see the result at once.
21. As a collector whose Pile Location was moved, deleted, given children or made a Deck while I scanned, I want the confirm refused and that Pile's Location picker reopened with my rows kept, so that cards don't land somewhere unexpected.
22. As a collector, I want the tray to keep its Sorting Setup and each row's Pile across a reload, as it keeps its rows today, so that a long session survives a closed tab.

## Implementation decisions

### Shape of a Sorting Setup

A Sorting Setup is data, not code. It holds ids, numbers and set ids only, so it fits in the Scan Tray, which holds no names, images or prices.

```ts
type PileCondition =
	| { kind: "set"; set_ids: string[] }
	| { kind: "category"; category: Category; elemental_type?: ElementalType; trainer_type?: TrainerType }
	| { kind: "deck_need" }
	| { kind: "beyond"; keep: number }
	| { kind: "price_at_least"; cents: number }
	| { kind: "each_set"; parent_id: string | null } // always matches
	| { kind: "other" }; // always matches

type Pile = {
	mark: "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";
	condition: PileCondition;
	location_id: string | null; // unused by each_set; null means the collector picks or creates it before confirm
};

type SortingSetup = { piles: Pile[] }; // 1 to 8 Piles; exactly one each_set or other, always last
```

- `set` matches copies of the listed sets.
- `category` uses the facets the Collection listing already filters on: `category`, `elemental_type` and `trainer_type` (`api/app/games/pokemon/inventory/collection.py`).
- `deck_need` matches the copies Decks are short. See [Deck need](#deck-need).
- `beyond` matches every copy past the first `keep` the collector owns, counting copies outside the scope first. With `keep: 4` and none owned elsewhere, the fifth copy of a card is the first match.
- `price_at_least` matches copies whose Card Edition has a price estimate at or above `cents`. A copy with no estimate never matches.
- `each_set` sends each set's copies to a Location named after the set under `parent_id`, Unsorted's level when null. It matches every copy, so it ends a Sorting Setup in place of `other`. The scanner shows the set code from `catalog_set_code` as its mark. Where a set has no code, the mark is the Pile letter and the set name.
- A Pile whose Location is the source leaves its copies where they are. They are shown in the review and never staged in the move.

The type lives in `web/src/games/pokemon/sorting/setup.ts`. The API validates the same shape with a Pydantic model when Sorting Setups are saved to the account. See [Where Sorting Setups live](#where-sorting-setups-live).

### Routing is one pure function in the web app

```ts
type CardFacts = { set_id: string; category: Category; elemental_types: ElementalType[]; trainer_type: TrainerType | null };
type CopyStanding = { owned_outside: number; deck_need: number; price_cents: number | null };
type PileCount = { pile: number; copies: number };

function routeCopies(setup: SortingSetup, card: CardFacts, standing: CopyStanding, from: number, copies: number): PileCount[];
```

`routeCopies` routes copies `from + 1` to `from + copies` of one Card Edition within one scope, copy by copy, and returns the count per Pile. Copy `i` meets `deck_need` when `i <= standing.deck_need`, and meets `beyond` when `standing.owned_outside + i > keep`. Stage 2 calls it once per Edition in the source Location with `from: 0`. Stage 3 calls it on each lock or stepper change, with `from` set to the copies of that Edition already in the tray.

Two shapes were considered:

| | Server plans the sort | Web app routes, server supplies facts (chosen) |
| --- | --- | --- |
| Route | `POST /api/sorting/plan {scope, setup}` returns groups | Standing comes with the reads each stage already makes |
| Scanner | A plan request after each lock, then the mark | The mark shows when the lock's existing `/api/scanner/printings` answer arrives |
| Setup changes in Sort Unsorted | A new request per change | Piles redraw at once, with no request |
| Owners | Rules in Python, tray counts in the browser | Rules in one TypeScript module; ownership and prices on the server |

The server-planned shape adds a second request in a row to every lock. The chosen shape adds none, and it keeps one routing implementation for both stages.

### Deck need

`deck_need` has one meaning in both stages. For one Card Edition and one scope, it is the copies Decks are short, less the loose copies that could fill them from outside the scope:

```
deck_need = max(0, shortfall - available_outside)
shortfall = sum over Deck List lines naming the Edition of max(0, line quantity - copies of it in that Deck, own and borrowed)
available_outside = Spare Copies of the Edition in Storage Leaves that aren't Decks, outside the scope
```

- In Stage 2 the scope is the source Location. In Stage 3 the scope is the tray, so `available_outside` counts every loose Spare Copy the collector owns.
- The shortfall counts a Deck's own and Borrowed Copies, as the Pick List does (`api/app/core/decks/ownership.py`). A Deck filled with a Friend's copies is not short.
- `available_outside` takes Spare Copies and their places from `spare_rule` and `reserved_picks` (`api/app/core/inventory/allocation.py`), so copies promised to a Loan or a Trade never count and are never worked out a second way.
- In Stage 2 it is at most the source Location's copies that no Loan or Trade promises, so a promised copy is never sent to a Deck.
- It counts physical copies and ignores the Want List counting setting, as the Pick List does.
- Unlike the Pick List, it does not offer one Deck's surplus to another Deck. A sort never takes cards out of a Deck.
- A new server function computes it. It does not reuse `allocate`, whose counts don't choose a source Location, or `edition_needs`, which answers what to buy.
- After a sort, the Pick List may suggest another Location for some copies, because it picks the largest Holding first. Either pick is correct. This spec does not change the Pick List.

### Standing

Standing is the per-Edition facts `routeCopies` needs: `owned_outside`, `deck_need` and `price_cents`. `price_cents` comes from `private_edition_quotes` (`api/app/games/pokemon/prices/prices.py`) under the request's `Budget`. A quote that is unpriced, or not read in time, is `null`, and the answer never says why.

- **Stage 2.** `POST /api/sorting/standing { location_id, cursor }` is signed in, owner-scoped, read-only and paged. Each page runs one Holdings and Deck List read for its Editions and one `private_edition_quotes` call. Each page carries `owner_revision`. The dialog shows Piles only when every page has the same revision. When pages differ, or the Collection's revision moves, it reads every page again and redraws the Piles before the collector can confirm.
- **Stage 3.** `POST /api/scanner/printings` gains an optional `with_standing: true`. The answer then also carries each Card Printing's `category`, `elemental_types` and `trainer_type`, and each Edition's standing. The lock already waits on this request, so the Pile mark costs no extra request. Standing is never stored in the tray. After a reload, the scanner reads it again for the tray's Editions. A refreshed standing routes only copies added after it. A copy that already has a Pile keeps it, because the card is already on that stack.
- **Offline.** The scanner already stops locking when `/api/scanner/printings` can't be reached. Scan sorting adds no offline mode.

### Writes

Each stage adds one write. Every write is idempotent through `location_command` and an `idempotency_key`, so a retry after a lost answer converges.

**Stage 1: create several Locations.** `POST /api/location-tree/batch` creates up to 100 Locations in one transaction. Its body is `{ locations: [{ key, name, parent_id | parent_key, parent_version, for_trade }], idempotency_key }`, and the answer maps each `key` to a Location id. The Location tree's existing rules apply: the name length, the depth limit of 12 and no Deck as a parent. When a name matches an existing sibling, ignoring case:

- A Storage Leaf is used as it is. Its For trade flag does not change, and the answer says so, so the review can show it.
- An Organizational Location is used as a parent. As a Pile destination it can't hold cards, so the review refuses that name and asks for another.
- A Deck refuses the whole batch with `LOCATION_NAME_CONFLICT`.
- A Storage Leaf that holds cards and would get a child refuses the whole batch with the existing conversion error. The review then offers the conversion step.

A sort that needs more than 100 new Locations sends more than one batch. Batches and the move that follows are separate commands. A failure after a batch leaves empty Locations, and a retry reuses them by name.

**Stage 2: one sort command.** `POST /api/moves/sort` moves cards from one source to several destinations in one command. It does not use the move manifest, as the Pick List's confirm does not, so it leaves the manifest table, its unique key and a selection the collector is staging in Collection unchanged.

- The body is `{ source_id, items: [{ edition_id, expected_version, quantity, destination_id }], idempotency_key }`. One Card Edition may appear once per destination, so one Edition can split across Piles. The idempotency digest covers the whole body.
- The command checks the source and every destination as a move commit checks them today, moves every item in one transaction under the owner lock and advances the owner revision once. A destination equal to the source is refused, because the dialog never stages one.
- It writes one Undo record of a new kind, `sort`, with a destination on each item. One Undo restores the whole sort. `UNDO_LIMIT` and the newest-only rule are unchanged.
- The previous application release treats every record kind except `add` as a move. On that path it answers `UNDO_INCOMPATIBLE` when an item's source reads NULL, which is how migration 046 kept it from misapplying an `add` record (`api/app/core/inventory/moves.py`, `undo`). A `sort` record therefore leaves the record's `source_id` and `destination_id` NULL. Its payload stays a JSON array, which the previous release reads with `jsonb_to_recordset`. Each item is `{ edition_id, quantity, from_id, to_id }`, with the source repeated on every item under `from_id`, never under `source_id`.
- The sort command writes its record directly. It does not use `record_undo` (`api/app/core/inventory/inventory_core.py`), which copies a single source into `source_id`.
- The migration widens `inventory_undo_action_check` to allow `sort`, and adds a `sort` branch to `inventory_undo_source_present` (`migrations/core/000_baseline.sql`): `source_id IS NULL AND destination_id IS NULL AND source_count = 1`. Loosening a check only expands the schema, so the previous release's CI passes against it.

This conflicts with the collector workspace spec's move rule. See [Conflicts with earlier decisions](#conflicts-with-earlier-decisions).

**Stage 3: one scanner save to several Locations.** `ScanSave` items gain an optional `location_id`. The top-level `location_id` stays the destination for items without one. Every destination is checked as one is today. `DESTINATION_CHANGED` names the Locations that failed, so the scanner reopens only those Piles' pickers. The tray and the save both cap at 200 Card Edition and Location pairs. The save still writes no Undo, as [ADR 0014](../../adr/0014-collection-import-in-scope.md) and the scanner spec decided.

### Sort Unsorted on the web

- **Sort Unsorted** sits in Unsorted's header. **Sort this Location** sits in the gear menu of any Storage Leaf that holds cards and isn't a Deck.
- The dialog reads the source Location's Holdings from the Collection listing and their standing, runs `routeCopies` and shows the Piles. Changing the Sorting Setup redraws the Piles with no request.
- The Location pickers offer Storage Leaves that aren't Decks, as the scanner's picker does. The sort command refuses a Deck destination too.
- **Sort N cards** creates any missing Locations with the batch route, then sends one sort command.
- After the sort, a toast offers **Undo**. When a `deck_need` Pile moved cards, the toast also offers **Open Decks**, where each Deck's Pick List is. This replaces the link to the Pick List that this spec first planned: a Pick List belongs to one Deck, and the standing the dialog reads counts Deck need without naming a Deck.
- The listing gives each Holding's `version`, so a card that changed in another tab fails the sort with `STALE_HOLDING`. The dialog then reloads the Piles, as Collection does for a stale move.

### Sort while scanning

- Before scanning starts, the collector picks or creates a Location for every Pile except a set Pile. Creating uses the batch route. Set Locations depend on which sets get scanned, so the confirm creates the missing ones with the batch route before it saves.
- A set Pile row stores its set id, not a Location id, until the confirm. The 200-pair cap counts a set Pile row as one Card Edition and set pair.
- When a card locks, the scanner routes its copy with the standing from the lock's `/api/scanner/printings` answer.
- The tray moves to version 2. `TrayV2` stores the Sorting Setup, and rows are keyed by Card Printing, Card Edition and Pile. A version 1 tray opens as a tray with no Sorting Setup.
- A row's Pile is set when its copies are routed. A finish chip change or a Scan Choice pick changes the row's Edition but not its Pile, because the card is already on that stack. The collector fixes a wrong Pile with **Move to Pile** on the row. Lowering a row's count never reroutes other rows.
- The Pile mark fills the guide area for one second after a lock, in the Pile's colour token, with the mark letter or set code. A screen reader hears "Pile B, Trade binder". Each Pile has its own tone, played only when the lock sound is on.
- The tray sheet groups rows under each Pile's name and Location.
- With no Sorting Setup chosen, the scanner behaves exactly as it does today.

### Ready-made Sorting Setups

Each ready-made setup names its Locations. The review offers to create any that don't exist, under Unsorted's level.

| Setup | Piles in order |
| --- | --- |
| By set | One Location per set under **Binder** |
| Decks, spares, then sets | Needed by a Deck to **Deck staging**, beyond 4 copies to **Trade binder**, one Location per set under **Binder** |
| Pull out value | Price at least $5 to **Valuable**, every other card to **Bulk box** |
| By card type | Pokémon to **Pokémon**, Trainers to **Trainers**, every other card to **Energy** |

Riftbound's own ready-made setups ([#953](https://github.com/ry-cen/prizecheck/issues/953)) go by set and by Card Type only, since it has no sort by price, no For trade and no counted Deck need:

| Setup | Piles in order |
| --- | --- |
| By Set | One Location per set under **Binder** |
| By Card Type | Legends to **Legends**, Units to **Units**, Spells to **Spells**, Gear to **Gear**, Battlefields to **Battlefields**, Runes to **Runes**, every other card to **Other Cards** |

A Card Type takes in its Champion and Signature cards. A card with several types goes to the first Pile that takes one, and a card whose type is unknown goes to **Other Cards**.

The collector can change any Pile's condition, number or Location before sorting.

### Starter Locations sets

| Set | Tree |
| --- | --- |
| Binder and bulk | **Binder**, **Bulk box**, **Trade binder** (For trade), **Deck staging**, **Valuable** |
| Simple | **Keep**, **Trade binder** (For trade), **Bulk box** |

Riftbound has its own sets ([#953](https://github.com/ry-cen/prizecheck/issues/953)), without the trade binder and **Valuable**, since it has no Trades and no sort by price:

| Set | Tree |
| --- | --- |
| Binder and bulk | **Binder**, **Bulk box**, **Runes**, **Deck staging** |
| Simple | **Keep**, **Bulk box** |

Unsorted stays the root Storage Leaf in every set. **Binder** is created empty, so a set Pile can add set Locations under it later.

### Where Sorting Setups live

The proposal stores named Sorting Setups on the account, with the account settings rules in `api/app/core/inventory/settings.py`: revision-checked, idempotent and never moving the inventory revision. A setup made on a desktop is then ready on the phone that scans. This depends on [#793](https://github.com/ry-cen/prizecheck/issues/793). Until #793 lands, Stage 2 ships with the ready-made setups, and each device remembers the last setup used.

### UI copy

Pile names, marks and counts follow the [UI copy rule](../../../AGENTS.md). Prices appear only as the threshold the collector set. The UI never names a price source and never says when a price was fetched.

## Conflicts with earlier decisions

- **Move destinations.** [ADR 0005](../../adr/0005-collector-workspace-multi-source-direction.md) made a move multi-source, and the [collector workspace spec](../collector-workspace/spec.md#multi-source-move-removal-and-undo-resolves-49) settled its commit as "One destination Storage Leaf". Stage 2 needs one move to several destinations with one Undo. A new ADR, 0028, records the change before ticket S5 starts. Removal is unchanged.
- **Scanner destination.** The card scanner spec records the owner decision "one Storage Leaf destination and no Deck". Stage 3 keeps "no Deck" and changes "one Storage Leaf" to "one Storage Leaf per Pile". ADR 0028 covers the scanner save too, and the scanner spec gets a superseded-text row. "No Undo" from ADR 0014 stays.
- **Prices while scanning.** The card scanner spec lists "Prices or values while scanning" as out of scope. A `price_at_least` Pile routes by price while scanning, though the scanner still shows no price. The owner decides whether Stage 3 offers it. See question 2.
- **CONTEXT.md.** **Card Scan** says "all into one chosen Storage Leaf". It becomes "into one chosen Storage Leaf, or one per Pile of a Sorting Setup". **Scan Tray** gains each row's Pile.
- **Tray contract.** The card scanner spec calls the tray's storage shape its contract. `TrayV2` replaces version 1 and opens version 1 trays without a Sorting Setup.

## Testing decisions

Tests assert what a collector sees: which Pile a copy goes to, where cards land and what one Undo restores.

- **`routeCopies`.** Table-driven unit tests cover first match, one Edition split across Piles by copy, `beyond` with copies owned outside the scope, `deck_need` for the first copies only, a missing price, `each_set` as the last Pile and `from` greater than zero.
- **Deck need.** PostgreSQL pytest covers a short Deck with loose copies outside the scope, a Deck filled with Borrowed Copies, copies promised to a Loan or a Trade, surplus in another Deck, two Decks naming one Edition and both scopes.
- **Standing.** PostgreSQL pytest covers owner scoping, paging, the revision on each page, a price read that runs out of budget and `/api/scanner/printings` with and without `with_standing`.
- **Batch create.** PostgreSQL pytest covers one transaction, each reuse case, the depth limit, For trade and an idempotent replay.
- **Sort command.** PostgreSQL pytest covers one Edition split across two destinations, one Undo restoring every item, `STALE_HOLDING`, a destination that gained children, a Deck as a destination, the source as a destination and replay. The previous release's Undo answers `UNDO_INCOMPATIBLE` for a `sort` record.
- **Scanner save to several Locations.** Pytest covers `DESTINATION_CHANGED` naming the failed Locations and the cap counted per pair.
- **Browser.** Specs run through `/verify-prizecheck`. Stage 1 creates a Starter Locations set from the empty Collection. Stage 2 sorts Unsorted with a ready-made setup and undoes the sort. Stage 3 uses the fake camera to scan cards into two Piles and confirms. Each runs on desktop and at phone width.
- **A person with a phone** checks that a Pile mark reads at arm's length, that the tones are told apart and that marks keep up with automatic capture on a stack of 50 cards.

## Out of scope

- Decks as Pile destinations. The Pick List puts cards into Decks.
- Changing the Pick List's suggested sources.
- Conditions on rarity, condition, grade or language. The Collection listing has no rarity today.
- Stage 3 for Riftbound, which has no scanner. It has Starter Locations and Sort Unsorted, each with its own ready-made sets and Sorting Setups ([#953](https://github.com/ry-cen/prizecheck/issues/953)).
- Binder pages and slot positions.
- Undo for a scanner save.
- Sorting without a review step.
- Sharing Sorting Setups with Friends.

## Open questions

1. Stage 2 and Stage 3 change two decisions: a move goes to one destination, and a Card Scan saves to one Storage Leaf. Do you approve both changes, recorded in ADR 0028? **Answered** (owner, 2026-12-06, [#805](https://github.com/ry-cen/prizecheck/issues/805)): yes, both, as [ADR 0028](../../adr/0028-sort-to-several-locations-with-one-undo.md) records.
2. Should Stage 3 offer `price_at_least` Piles, against the scanner spec's "no prices while scanning"? **Answered** (owner, 2026-12-06, [#805](https://github.com/ry-cen/prizecheck/issues/805)): yes. A Pile may route by price while scanning, and the scanner still never shows a price ([ADR 0028](../../adr/0028-sort-to-several-locations-with-one-undo.md)).
3. Should Sorting Setups live on the account, after #793, or on each device?
4. Is 8 Piles the right cap? More Piles than stacks fit on a table can slow a collector down.
5. Should Stage 2 sort any Storage Leaf that isn't a Deck, or only Unsorted at first?
6. Is rarity worth adding to the Collection listing so that a rarity condition can follow?

## Delivery

Each ticket below is one pull request to `dev`. Tickets with no dependency can run in parallel.

| Ticket | Change | Depends on |
| --- | --- | --- |
| S1 | API: `POST /api/location-tree/batch` | none |
| S2 | Web: Starter Locations from the empty Collection and the Locations sidebar | S1 |
| S3 | Web: `routeCopies`, `SortingSetup` and the ready-made setups, with unit tests | none |
| S4 | API: the Deck need function and `POST /api/sorting/standing` | none |
| S5 | ADR 0028 and `POST /api/moves/sort` with its Undo kind | none (owner answer 1 given 2026-12-06) |
| S6 | Web: Sort Unsorted dialog | S1, S3, S4, S5 |
| S7 | API: `with_standing` on `/api/scanner/printings` and the scanner save with a Location per item | S4, S5 (owner answer 2 given 2026-12-06) |
| S8 | Web: Tray version 2, Pile marks and tones, sorted confirm | S1, S3, S7 |

Stage 1 is S1 and S2. Stage 2 adds S3 to S6. Stage 3 adds S7 and S8, and starts after Stage 2 has shipped, so the ready-made setups and the Pile cap can change with what collectors do in Sort Unsorted.
