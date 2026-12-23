# Riftbound Decks check against Riftbound's own Standard

**Status:** accepted. The owner approved the rules, the ban list and these choices on 2026-12-22 for [#959](https://github.com/ry-cen/prizecheck/issues/959). The rules, their sources and the build slices are in the spec, `docs/planning/riftbound-deck-formats/spec.md`.

**Context.** Riftbound has its own Standard, set by Riot Games. It shares a name with Pokémon's and none of its rules. A Riftbound Deck List holds Editions and quantities, with no sections, and the publisher's rules match cards by name.

**Decision.**

- **ADRs 0010 and 0011 apply to Riftbound.** Read "Standard" in them as Riftbound's own. A check is advisory, missing data gives `unknown`, and publishing needs a legal result ([ADR 0010](0010-advisory-format-legality-in-scope.md), [ADR 0011](0011-publishing-needs-a-legal-target-format.md)).
- **Rules match by Card Identity.** Copy limits, bans and set legality all go by name, across sets, art and finishes. Riftbound uses no Reprint Groups.
- **`standard` means Riftbound Standard in Riftbound's database.** The database is separate, so the value needs no prefix. A Riftbound migration will narrow the core `target_format` constraint to `standard`.
- **The sideboard is inferred.** Main Deck cards 41 to 50 count as the sideboard, and the result says so in a note. The Deck List stays as it is. A collector who has 43 cards by mistake sees Legal, with the note.
- **Only global sets and bans count.** An unchanged preconstructed Deck with banned cards is Not legal, because the app can't tell that a Deck is preconstructed.
- **Rules, bans and card corrections change by commit.** Nothing checks the publisher's page automatically.
- **The code is Riftbound's own.** It lives in `api/app/games/riftbound/formats/` and imports nothing from Pokémon ([ADR 0023](0023-split-core-and-games-by-composition.md)).

**Considered options.** Accepting exactly 40 cards would make every Deck with a sideboard Not legal. Storing a real sideboard is the most exact, but it changes the shared Deck List, import, export and grouping. It can follow as its own ticket.

**Consequences.** Someone must read the Rules Hub on each set release and ban window, and commit the change. A ban announced a day ahead may reach the app late.
