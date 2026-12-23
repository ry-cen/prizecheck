# Check a Riftbound Deck against Standard

**Status:** draft for the owner's approval. Nothing here is built. [#959](https://github.com/ry-cen/prizecheck/issues/959) requires the owner to approve the rules first.

**Tracking:** [#959](https://github.com/ry-cen/prizecheck/issues/959), part of [#683](https://github.com/ry-cen/prizecheck/issues/683). [#960](https://github.com/ry-cen/prizecheck/issues/960) (publishing) depends on it.

**Rules read:** 2026-12-22. If you build this in 2027, read the sources again first. The rules on rotation may change with the year, and the Legacy set releases on 2027-01-29.

## What we are building

A Riftbound Deck shows whether its Deck List is **Legal**, **Not legal** or **Unknown** in Standard, with plain reasons. The check includes the publisher's ban list. It is advisory: it never blocks editing a Deck List or moving cards ([ADR 0010](../../adr/0010-advisory-format-legality-in-scope.md)).

Standard is the only Format, so there is no Format picker. No Pokémon rule applies to a Riftbound Deck.

Out of scope: 2v2 Constructed, Sealed and Draft, regional ban lists, publishing (#960), and a check of whether a physical Deck matches its list.

## Sources

The publisher is Riot Games. Every rule below comes from its own site, and all of these pages could be read. No rule rests on an unofficial source.

| Id | Document | Version | Used for |
| --- | --- | --- | --- |
| HUB | [Rules Hub](https://playriftbound.com/en-us/rules-hub/) | "Constructed Format Legality", last updated 2026-11-23 | Legal sets, the full ban list, rotation |
| CR | [Core Rules (PDF)](https://cmsassets.rgpub.io/sanity/files/dsfx7636/news_live/5c7946f7c3b8c6e0faff85ab6dadc6d2e721ea94.pdf) | Last updated 2026-10-09, [effective 2026-10-16](https://playriftbound.com/en-us/news/announcements/core-rules-radiance-patch-notes-effective-october-16-2026/) | Deck construction |
| TR | [Tournament Rules (PDF)](https://cmsassets.rgpub.io/sanity/files/dsfx7636/news_live/861752822d217edf37d9febaeaf77a7d924c1bb6.pdf) | Last updated 2026-10-09, [effective 2026-10-16](https://playriftbound.com/en-us/news/announcements/october-2026-tournament-rules-changelog/) | Exact sizes, sideboard, card legality |
| B1 | [First bans](https://playriftbound.com/en-us/news/announcements/announcing-riftbounds-first-bans/) | Effective 2026-03-31 | Ban dates |
| B2 | [July bans](https://playriftbound.com/en-us/news/announcements/july-ban-list-updates/) | Effective 2026-07-24 | Ban dates, separate 2v2 list |
| B3 | [September bans](https://playriftbound.com/en-us/news/announcements/september-ban-list-updates-effective-september-18-2026/) | Effective 2026-09-18 | Ban dates |
| B4 | [Radiance bans](https://playriftbound.com/en-us/news/announcements/radiance-ban-list-updates-effective-november-23-2026/) | Effective 2026-11-23 | Ban dates, regions, 2027 ban windows |
| ERR | [Radiance errata](https://playriftbound.com/en-us/news/announcements/radiance-errata-updates/) | Radiance | Neeko's text |
| NOTES | [Radiance patch notes](https://playriftbound.com/en-us/news/announcements/core-rules-radiance-patch-notes-effective-october-16-2026/) | Effective 2026-10-16 | How Neeko's extra Legends work |
| SETS | [Products and sets into 2027](https://playriftbound.com/en-us/news/announcements/products-and-sets-into-2027/) | No version | Legacy's release date |
| GAL | [Card gallery](https://playriftbound.com/en-us/card-gallery/) | No version, 1,408 entries with one repeated | Comparing card facts |

The PDF links change with each edition. Open them from the Rules Hub.

TR overrides CR where they differ, for competitions (TR 104.1). That matters for deck size: CR 103.3 says "at least 40", and TR 402.1 says "exactly 40". Standard is a competition Format, so the check uses 40 exactly.

## Standard's rules

| # | Rule | Source |
| --- | --- | --- |
| R1 | **Legend:** exactly 1 Champion Legend. Its Domains are the Deck's Domain Identity. Neeko, below, is the one exception. | TR 402.1, CR 103.2 |
| R2 | **Main Deck:** exactly 40 Units, Gear and Spells, counting the Chosen Champion. | TR 402.1, CR 103.3 |
| R3 | **Chosen Champion:** 1 of the 40 is a Champion Unit with the Legend's champion tag. A Signature Unit doesn't count. | CR 103.3.a |
| R4 | **Runes:** exactly 12, each of a Domain in the Domain Identity. The rules set no copy limit for Runes. | TR 402.1, CR 103.4 |
| R5 | **Battlefields:** exactly 3, each with a different name. | TR 402.1, CR 103.5 |
| R6 | **Sideboard:** optional, 10 cards or fewer, and only cards that are valid in the Main Deck. | TR 601.1.c |
| R7 | **Copies:** up to 3 of a name across the Main Deck and sideboard, counting the Chosen Champion. | CR 103.3.b, TR 403.3 |
| R8 | **Unique:** 1 of a name if the card has the Unique keyword. | CR 825.3 |
| R9 | **Signature cards:** 3 in total, whatever their names, all with the Legend's champion tag. | CR 103.3.d |
| R10 | **Domains:** every Domain on a Main Deck card, sideboard card, Rune or Battlefield must be in the Domain Identity. A card with no Domain fits any Deck. | CR 103.2.b, 103.3.c, 103.5.b |
| R11 | **Legal sets:** the card is from a legal set, or shares its name with a card from one. | TR 601.2.a |
| R12 | **Overnumbered reprints:** a reprint numbered above its set's size, such as 300/250, doesn't make the card legal in that set's Format. | TR 601.2.c |
| R13 | **Bans:** a banned card can't be in the Deck or the sideboard. | TR 601.2.d |

**Legal sets now** (TR 601.3.c): Origins: Proving Grounds (OGS), Origins (OGN), Spiritforged (SFD), Unleashed (UNL), Vendetta (VEN) and Radiance (RAD). [Legacy (LGC)](https://playriftbound.com/en-us/news/announcements/products-and-sets-into-2027/) releases on 2027-01-29 and is not in TR yet.

**Rotation.** The two official documents differ. TR 601.3.b says each Standard is "the current year's sets plus the previous year's sets", which would drop Origins in 2027. HUB is newer. It says all sets are legal now and that rotation is planned to start in 2028. This spec follows HUB and the named list in TR 601.3.c, and it schedules no rotation.

**Neeko, Blending In** (RAD 167/167) changes R1. A Deck that has it may add up to 3 extra Legends with different names (ERR, CR 103.1). ERR's new text says "choose up to 3". TR 401.2.a, NOTES, GAL and an example in CR 103.1 still say 3. This spec follows ERR, which corrects the card itself, so the extra Legends are optional.

The sources ask only that the extra Legends have different names. The check therefore exempts them from R10, and still applies R11 to R13 to them.

### The Standard ban list

HUB lists 15 cards and 7 Battlefields. No Legend is banned in Standard, and there is no "restricted" list.

| Effective | Cards | Battlefields | Source |
| --- | --- | --- | --- |
| 2026-03-31 | Called Shot; Draven, Vanquisher; Fight or Flight; Scrapheap | Dreaming Tree; Obelisk of Power; Reaver's Row | B1 |
| 2026-07-24 | Stealthy Pursuer | The Arena's Greatest; Aspirant's Climb | B2 |
| 2026-09-18 | Ekko, Recurrent; Stacked Deck | None | B3 |
| 2026-11-23 | Riven, Broken Blade; Zhonya's Hourglass; Stellacorn Herder; Nocturne, Horrifying; Rhasa the Sunderer; Brynhir Thundersong; Dazzling Aurora; Baited Hook | Emperor's Dais; Star Spring | B4 |

- **2v2 has its own list.** It adds the Legend Master Yi, Wuju Bladesman. Don't put that card in the Standard rules.
- **Regions differ.** From 2026-11-23, Korea and the Traditional Chinese regions follow other lists until sets release there (B4). TR 601.2.b also limits which cards are legal by each region's release date, until regions reach parity. The check uses the global sets and bans.
- **Preconstructed Decks are an exception.** At low-level events, a player may use an unchanged preconstructed Deck that has banned cards (TR 601.2.d.2).
- **2027 bans have windows.** Riot plans to announce bans only on the Friday two weeks before each Continental and the Friday two weeks after (B4).

## How rules match cards

### A card is its name

Copy limits, bans and set legality all go by name. For a card with a subtitle, the name is "[Short Name], [Subtitle]" (CR 132.4). Translations share a name (CR 132.3). "Kai'Sa, Evolutionary" and "Kai'Sa, Survivor" are different cards.

A Riftbound **Card Identity** already means one name. The normaliser takes the marker off the end, such as "(Alternate Art)", folds case and spacing, and `catalog_identity.identity_key` is unique. So:

- count copies and match bans by Card Identity, across sets, art versions and finishes;
- don't use Reprint Groups. In Pokémon they join Printings with the same rules text. Riftbound's rules have no such idea.

**A ban needs both names.** HUB says "Dreaming Tree", and both the catalog's source and GAL say "The Dreaming Tree". HUB also prints curly apostrophes, and the source has straight ones. Each ban therefore records the publisher's name and the catalog's `identity_key`. In the source, the other 21 names match once apostrophes are straightened.

### Facts each check needs

`riftbound_card_facts` in #883 has one row per Printing: `card_types`, `domains`, `energy_cost` and `power_cost`.

| Check | Fact | In #883? |
| --- | --- | --- |
| R1 to R6: which part of the Deck a card is in | Card type | Yes |
| R3: Champion Unit | `Champion Unit` in `card_types` | Yes, but the source is wrong for some cards |
| R9: Signature card | `Signature Spell`, `Signature Gear` or `Signature Unit` in `card_types` | Yes |
| R3, R9: matching the Legend | **Tags** | **No** |
| R4, R10: Domain | `domains` | **Partly.** An empty array means both "no Domain" and "not recorded" |
| R8: Unique | **The Unique keyword** | **No.** It is `[UNIQUE]` in the source's rules text, on 3 cards today |
| R11, R12 | Set and collector number | Already in the catalog |
| R7, R13 | Card Identity | Already in the catalog |
| Every check | **Whether the Printing is held for review now** | **No** |

Energy and power costs are not needed.

**Champion tag.** Cards carry champion and region tags together, such as `Jinx;Zaun`. CR 133.8.b defines Champion Tags, but the full list in CR 763.1 doesn't mark which tags they are. In the source a Legend's only tag is its champion tag, so a card matches when it has the Legend's tag. Remove repeats first: four promo Legends read `Sett;Sett` or `Ezreal;Ezreal`. A Legend with no tag, or with two different tags, is unknown.

### The source's facts have gaps and errors

I compared the source's data of 2026-12-21 with GAL by set code and number, and 1,399 entries matched. The counts are Printings.

| Difference from GAL | Count | Example |
| --- | --- | --- |
| Domain missing, but GAL has one or says "Colorless" | 34, of which 3 are tokens | Doran's Blade is Body |
| Domain present, but GAL has another | 11 | Demon Shade: Fury in the source, Chaos in GAL |
| Champion Unit recorded as a plain Unit | 8 | Fiora, Victorious |
| No card type at all, but GAL says Champion Unit | 6 | Ornn, Blacksmith (Alternate Art) |
| Champion tag missing or different, not counting the row above | 3 | Orianna, Lady of Clockwork has no tag |

GAL has gaps too: 11 Radiance cards have no Domain there, and GAL tags Karma, Channeler as Vi. Neither source settles a disagreement alone. A person has to read the card.

So the build needs **reviewed facts**: a committed file that corrects a card's type, Domains, tags or Unique, with the address of the evidence. A reviewed fact wins over the source.

### When a fact is unknown

Missing data gives **Unknown**, never Legal or Not legal.

1. **Held cards.** A card held for review checks as unknown. Give no other reason for it, even if its name is banned. Most held cards are not in the Catalog, so a Deck List can't name them. This rule covers a card that was accepted, added to a Deck, and then held.
2. **Missing facts.** Use a reviewed fact first. Otherwise use what the card's accepted Printings record. If none records it, or they disagree, it is unknown.
3. **Unlisted sets.** A card whose only sets are missing from the rules is unknown. A promo is legal when a Printing with its name, in normal numbering, is in a legal set. If the Catalog has no such Printing, the card is unknown, because that Printing may be held.
4. **Counts.** Let `K` be the copies known to belong to a section and `U` the copies of unknown type. Each section has a smallest and a largest size:

   | Section | Smallest | Largest |
   | --- | --- | --- |
   | Legends | 1 | 1, or 4 with Neeko |
   | Main Deck cards | 40 | 50 (40 under Q2 option B) |
   | Runes | 12 | 12 |
   | Battlefields | 3 | 3 |

   The size is broken when `K > largest` or `K + U < smallest`. It is met when `K >= smallest` and `K + U <= largest`, and unknown otherwise. A limit such as R7 is broken when the known copies alone exceed it, and unknown when only the unknown copies could.
5. **No clear Legend.** R3, R4, R9 and R10 compare cards with the Legend. With no Legend, or with several and no Neeko, report R1 and skip those comparisons. If the Legend's tag or Domains are unknown, or the Legend is held, the comparisons that need that fact are unknown. Report them once for the Deck, not once for each card. R9's limit of 3 doesn't need the Legend and always applies.
6. **The result.** One broken rule makes the Deck Not legal, even beside unknowns. With none broken, one unknown makes it Unknown. This is Pokémon's rule.

**Normal numbering.** Only a number in the form `43/167` or `43a/167`, no higher than the set's size, makes a name legal through R11. Three other forms appear in the source and don't: a number above the size, a special number such as `SP1/005`, and a Rune number with no size, such as `R04a`. A card with only those Printings in the Catalog is unknown.

As of 2026-12-21, R12 affects no card: all 1,093 names in the source have a normally numbered Printing in a legal set. Build R12 anyway, because rotation will need it.

### What a flat Deck List can't say

A Deck List holds Editions and quantities, with no sections. Decklist Import reads the `Champion` and `Sideboard` headers and keeps no section on the saved lines. Card type tells Legends, Battlefields, Runes and Main Deck cards apart. Three things stay unrecorded:

- **The Chosen Champion.** The check needs only one Champion Unit that matches the Legend. Which copy starts in the Champion Zone never changes the result.
- **The sideboard.** Recommended ([Q2](#questions-for-the-owner)): treat Main Deck cards 41 to 50 as the sideboard, and say so. With 41 to 50 cards, a Deck that satisfies the other rules can always be split into 40 and a sideboard; R9 has its own test below. More than 50 is Not legal.
- **The leading Legend in a Deck with Neeko.** Check the Deck once with each Legend as the lead, 4 at most. If any reading passes, show it. Otherwise show the reading with the fewest broken rules, and the first in the Deck List's order on a tie.

R9 needs care with a sideboard. CR 103.3.d caps Signature cards per Deck but doesn't say whether the sideboard counts. NOTES reads "your deck" as "Main Deck or sideboard" for Neeko, which suggests that it does, but no rule says so for Signature cards. Let `S` be the Signature cards and `B` the Main Deck cards above 40, or 0. `S - B > 3` is broken, because no split leaves 3 or fewer in the 40. If `S > 3` but `S - B <= 3`, the rule is unknown. If any card's type is unknown, `S > 3` is unknown too.

## Fit with Pokémon

**How Pokémon works today.** Each Format has a dated rules file, `api/app/games/pokemon/formats/format_rules/*.toml`, changed by commit. A test pins each file's contents. `format_evaluator.py` is pure: it takes resolved lines, rules and a date, and returns a status with issues. `deck_format_checks.py` serves `GET /api/decks/{deck_id}/format-checks`, and Deck List commands return the result too. Results are saved in `deck_format_result`. The deck builder shows the result beside the Target Format, with a dialog of reasons. The Catalog filters by Format, and card popups show each Format's standing.

| Part | Riftbound |
| --- | --- |
| Statuses, their words and tones; issue shape (`code`, `reason`, `kind`, `effect`, `lines`) | Same shape and words |
| Dated rules file, changed by commit and pinned by a test | Same method, own file and schema |
| Pure evaluator, unknown never becomes legal, `as_of` date | Same design, own code. Pokémon's has marks, Reprint Groups and Basic Energy throughout |
| Result button and results dialog | Share the game-free parts. Each game passes its own labels |
| `deck_format_result` cache | Don't build it. A Riftbound check is one short query and no Reprint Groups. Add a cache only if a measured read is slow |
| Results returned by Deck List commands | Don't change the core commands. The page reads the check again after each saved edit |
| Target Format menu | Left out while there is one Format |

[ADR 0023](../../adr/0023-split-core-and-games-by-composition.md) decides where code goes. Riftbound's rules live in `api/app/games/riftbound/formats/` and import nothing from `games/pokemon`. Move code to core only if it exists already and has no game values.

## Data and upkeep

### The stored Format

Keep `deck_list.target_format = 'standard'`. Riftbound has its own database, so in that database the value means Riftbound Standard. A new value such as `riftbound_standard` would need a backfill and a different core default, and would tell nobody more.

What is wrong today is the constraint, which also allows Pokémon's `expanded` and `glc`. A Riftbound migration, at the next free number after #883's `007`, does this:

1. Drop `deck_list_target_format_check` and add it again as `CHECK (target_format = 'standard')`.
2. Change no rows. No Riftbound route has ever written the column, so every row should hold the default.
3. If a row holds anything else, the new constraint fails and the migration stops with nothing changed. The owner then looks at the row. Don't overwrite it.

**Rollback.** Older code never reads the column and only inserts the default, so it runs unchanged on the new constraint. An application rollback needs no database step. To undo the constraint too, drop it and add back the three-value check. No data changes either way.

**A second Format later** needs a rules file, a wider constraint, a route that sets the Target Format, and the picker.

The constraint belongs to a core table. Riftbound's `002_core_references.sql` already adds foreign keys to core tables, but no game migration has redefined a core constraint before. `test_fresh_entry_runs_exactly_core_and_the_riftbound_track` requires Riftbound's core objects to match the core baseline exactly, so slice 3 gives that test one named exception.

### Rules file

`api/app/games/riftbound/formats/rules/standard.toml` holds:

- `revision`, `published`, and `covers_from = 2026-11-23`. A check for an earlier date is unknown;
- the sizes and limits of R1 to R9;
- one entry per legal set: the catalog's set id, the code, the name, `legal_from`, and an optional `rotates_on`;
- one entry per ban: the publisher's `name`, the catalog's `identity_key`, `banned_from`, an optional `lifted_on`, and `source`;
- the extra-Legend entry for Neeko, Blending In.

Add Legacy only when TR lists it. Until then its cards check as unknown, which is correct before release.

`reviewed_facts.toml`, beside it, holds the reviewed facts by `identity_key`.

### When the ban list changes

Riot announced each of the four updates before or on the eve of its effective date: 1, 7, 3 and 10 days ahead. A commit can meet most of them, but a one-day notice may leave the app out of date for a short time.

1. Read the announcement and HUB. Check that the change applies to Standard, not only to 2v2.
2. Add each ban with its `banned_from` date. To lift a ban, set `lifted_on`. Never delete an entry.
3. Raise `revision`, set `published`, and update the pinned test.
4. Run `scripts/riftbound_format_audit.py` against the catalog. It must match every `identity_key`.
5. Merge and deploy with the owner's approval. A future `banned_from` takes effect on its own day, so deploy early.

Do the same for each set release, using TR 601.3.c. Check HUB on each set's release day and, in 2027, on both Fridays around each Continental.

## What the collector sees

Follow AGENTS.md's UI copy rule: no source names, set ids, codes, check times or internal reasons.

**Deck builder.** The Deck's header shows **Standard · Legal**, **Standard · Not legal** or **Standard · Unknown**. The number of issues is only in the button's accessible name, as in Pokémon. The owner decided this on 2026-12-23; the header used to show the count. "Standard" is plain text, not a menu. The result is a button that opens **Standard Result**, which has an **As Of** date, **Deck Issues**, **Card Issues** and the disclaimer. A card with a problem is marked in the Deck List. Status is said in words, never by colour alone.

| Situation | Text |
| --- | --- |
| Wrong Main Deck size | A Standard deck has exactly 40 Main Deck cards; this one has 38 |
| Cards 41 to 50 | 3 cards over 40 count as your sideboard |
| Over 50 | A Standard deck has 40 Main Deck cards and up to 10 in the sideboard; this one has 53 |
| Legends | A Standard deck has exactly 1 Legend; this one has none |
| Legends with Neeko | With Neeko, Blending In, a deck can have up to 3 extra Legends; this one has 4 |
| Repeated Legend with Neeko | Each extra Legend must be different |
| Runes, Battlefields | A Standard deck has exactly 12 Runes; this one has 10 |
| Repeated Battlefield | Obelisk of Power is in the deck twice; each Battlefield must be different |
| No Chosen Champion | No Champion Unit matches your Legend |
| Copies | More than 3 copies of Fiery Blade (4) |
| Unique | Only 1 copy of Forgefire Cape is allowed (2) |
| Signature cards | More than 3 Signature cards (4), or This Signature card doesn't match your Legend |
| Domain | Mind isn't one of your Legend's Domains |
| Ban | Banned in Standard since November 23, 2026 |
| Signature cards that may be in the sideboard | This deck has 4 Signature cards. The rules don't say whether the sideboard counts toward the limit of 3 |
| Held, or any missing fact | We can't check this card yet |
| A section size that depends on such a card | We can't count the Main Deck yet, because we can't check every card |
| The Legend's facts are missing | We can't check cards against your Legend yet |
| Set not in the rules, or only unusual numbering | We don't know yet whether this card is legal in Standard |
| **As Of** before the rules start | We can only check from November 23, 2026 |

The sideboard text is a note, not an issue. The disclaimer reads: "This is a guide, not a ruling. Check with your event before you play."

Pokémon's dialog also shows a rules version. Riftbound leaves it out, because it doesn't help a collector decide anything.

**Card popup and Catalog.** The popup shows the card's Format Standing: Legal, Not legal or Unknown in Standard, with the date for a ban. The Catalog and the deck builder's Library get a **Legal in Standard** filter, as Pokémon has a Format filter.

The Library starts on **Legal in Standard**, as Pokémon's Library starts on the Deck's Target Format, and the collector can switch it to **Any**. The owner decided this on 2026-12-23. The filter counts in the **Filters** badge and shows as a chip under the search. The choice stays while the collector moves between Library and Deck; opening another Deck starts on Legal in Standard again. The Catalog still starts on Any.

## Build slices

Each slice is one pull request to `dev` with an independent review. The owner's answers to Q1 to Q5 come first. Slices 1 and 3 can then start at once.

### 1. Standard's rules and evaluator

Add `rules/standard.toml`, its strict loader and a pure evaluator. No database and no route.

- [ ] Every rule R1 to R13 has a passing and a failing test, and every fact has an unknown test.
- [ ] Tests cover a missing Legend, two Legends without Neeko, and a Legend with unknown facts.
- [ ] Tests cover Neeko with 1, 2, 4 and 5 Legends, a repeated Legend, and an extra Legend of another Domain. They also cover Main Deck counts of 39, 40, 41, 50 and 51; and the Signature formula at its edges.
- [ ] A ban applies from `banned_from`, not the day before, and stops on `lifted_on`.
- [ ] Two Printings of one name count together. A held Printing of a banned name is unknown.
- [ ] The file is pinned, and a bad key, date or duplicate stops the loader.
- [ ] `check_python_boundaries.py` passes.

**Depends on:** Q1 to Q5.

### 2. The missing card facts

Extend `riftbound_card_facts` with tags, Unique, and whether the Domain was recorded. Backfill from `riftbound_group_snapshot`, as #883's migration does. Add `reviewed_facts.toml` and `scripts/riftbound_format_audit.py`.

- [ ] A Domain of `None` in the source reads as no Domain. A missing Domain reads as unknown. #883's filters behave as before.
- [ ] A reload and the backfill give the same facts for the same record.
- [ ] One function says whether a Printing is held now. Pending `catalog_review` rows aren't enough, because the writer never closes them.
- [ ] The audit reads the catalog and lists each ban with no Card Identity, each card missing a needed fact, and each set missing from the rules. It writes nothing.
- [x] The owner has reviewed the facts for the cards in [the gaps table](#the-sources-facts-have-gaps-and-errors), on 2026-12-22.
- [ ] Rollback: the previous release runs with the new columns in place.

**Depends on:** #883 and #945, which decides how a held card is recorded.

### 3. Riftbound's own Standard value

Add the constraint migration from [The stored Format](#the-stored-format).

- [ ] Every existing row still reads `standard`, and `expanded` and `glc` are refused.
- [ ] A database with another value stops the migration and changes nothing.
- [ ] The previous release creates a Deck on the new schema. The rollback statement restores the old check.
- [ ] Pokémon's schema and the core baseline are unchanged.
- [ ] `test_the_target_format_column_is_never_read_written_or_returned` is updated: it sets `glc` directly, which the database will now refuse.
- [ ] `test_fresh_entry_runs_exactly_core_and_the_riftbound_track` allows this one constraint to differ and nothing else.

**Depends on:** Q1.

### 4. The check route

Add `GET /api/riftbound/decks/{deck_id}/format-checks?as_of=` and its generated client. It answers with `deck_list_revision`, `format` (`"standard"`), `status`, `issues`, `evaluated_on`, `notes` and `disclaimer`. `evaluated_on` is the date the Deck was checked for, as in Pokémon's answer: the `as_of` sent, or today in UTC when none was.

The owner approved this route and its answer on 2026-12-22, including `evaluated_on`.

- [ ] Another collector's Deck answers as a missing one does.
- [ ] The result and the Deck List revision come from one snapshot.
- [ ] `evaluated_on` is the date the check used, and the clock is read once per request.
- [ ] No Deck List edit, Move or import is refused because of a result.
- [ ] The answer holds no source name, set id or provenance.
- [ ] Record the time to check a 60-line Deck List.
- [ ] `test_riftbound_serves_the_deck_fundamentals_and_no_format_route` lists the new route. Pokémon's API snapshots are unchanged.

**Depends on:** 1, 2 and 3.

### 5. The result in the deck builder

Share the game-free parts of `FormatResultsDialog.tsx` and `targetFormat.ts`. Show the result, dialog and marked cards in Riftbound's deck builder.

- [ ] The result updates after an edit, an Undo and an import. A result for an older Deck List revision is never shown as current.
- [ ] A failed check shows a Retry and leaves the Deck List editable.
- [ ] Browser specs cover Legal, Not legal, Unknown, a banned card and a sideboard, at desktop and phone widths, by keyboard, with focus returned.
- [ ] Pokémon's Target Format specs pass unedited.

**Depends on:** 4.

### 6. Standing in the card popup and Catalog

- [ ] The popup shows Legal, Not legal or Unknown, and a ban's date.
- [ ] **Legal in Standard** shows only cards that are Legal, so it hides Not legal and Unknown ones. It combines with #883's filters.
- [ ] The deck builder's Library starts on Legal in Standard, and the Catalog on Any.
- [ ] A promo of a legal card is legal. Every Printing of a banned card is Not legal.
- [ ] Browser specs cover both at desktop and phone widths.

**Depends on:** 4, #883 and #947.

### 7. The upkeep runbook

- [ ] `docs/operations/riftbound-format-rules.md` gives the steps under [When the ban list changes](#when-the-ban-list-changes), and the steps for a set release and a rotation.
- [ ] A trial run adds and lifts a made-up ban on a branch, without a deploy.

**Depends on:** 1 and 2. Finish it before slice 5 reaches collectors.

#960 needs slices 1 to 4. ADR 0011's publish gate, which needs a Legal result, is built there.

## Proposed documentation changes

**A new ADR**, "Riftbound Decks check against Riftbound's own Standard", at the next free number when slice 1 is built. It would record that:

- Riftbound's rules match by Card Identity, not Reprint Group;
- `standard` in Riftbound's database means Riftbound Standard, and Riftbound's migrations narrow the core constraint to it;
- the sideboard is inferred, if the owner accepts Q2;
- [ADR 0010](../../adr/0010-advisory-format-legality-in-scope.md) and [ADR 0011](../../adr/0011-publishing-needs-a-legal-target-format.md) apply to Riftbound, reading "Standard" as Riftbound's own.

Nothing here conflicts with an accepted ADR.

**`CONTEXT.md`** has no Riftbound rules terms. Slice 1 adds Legend, Domain, Domain Identity, Champion Unit, Chosen Champion, Signature Card, Rune, Battlefield, Main Deck and Sideboard. It also notes that Reprint Group and its use in Format Standing are Pokémon's.

## Questions for the owner

1. **Do you approve rules R1 to R13 and the ban list above?** #959 needs this before any build. *Recommended: yes.*
2. **How should the check treat a sideboard?**
   - A. Count Main Deck cards 41 to 50 as the sideboard and say so. No change to stored Decks. *Recommended.* A collector who has 43 cards by mistake sees Legal, with a note.
   - B. Accept exactly 40. Any Deck with a sideboard is Not legal.
   - C. Store a real sideboard. This is the most exact, and it changes the shared Deck List, import, export and grouping. It could follow later as its own ticket.
3. **Which region's legal sets and bans does the check use?** *Recommended: the global ones only*, with no mention of Korea or Traditional Chinese regions. The alternative is a region setting.
4. **How should an unchanged preconstructed Deck with banned cards show?** *Recommended: Not legal.* It is legal only at low-level events, and the app doesn't know a Deck is preconstructed. The alternative is a note under the bans.
5. **How are the ban list and wrong card facts updated?**
   - A. By commit, as Pokémon's rules are. *Recommended.*
   - B. From an owner screen, with no deploy. This is quicker on the day, and it needs a new screen, an audit record and its own tests.
6. **Should the app check Riot's page for ban changes by itself?** *Recommended: no.* Use the dates in the runbook. A scheduled check would send automated requests to Riot's site, and I haven't reviewed its terms.
7. **Should the Catalog get the Legal in Standard filter now?** *Recommended: yes*, in slice 6, to match Pokémon. It can be dropped without affecting the other slices.

## What I could not verify

- **Signature cards in a sideboard.** No rule says whether they count toward the 3. The check answers Unknown where it matters.
- **The Domains of Neeko's extra Legends.** The sources ask only for different names. CR 103.2.b.1 says broadly that cards in a Deck follow its Domain Identity, so an official answer could change the exemption.
- **Rotation in 2027.** TR and HUB differ, as described above. Check again when Legacy releases.
- **The card data errors.** I compared two data sets and looked at no physical cards.
- **The live dev catalog.** I read the public source data, not the dev database. Counts there may differ, and I don't know how many Riftbound Deck Lists exist or that each stores `standard`.
- **Release dates of older sets.** TR dates only Radiance. The rules start on 2026-11-23, when all six sets were already legal, so the earlier dates are not needed.
