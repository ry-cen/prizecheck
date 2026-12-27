# Riftbound publishes to a public folder of its own

**Status:** accepted on 2026-12-26 for [#1084](https://github.com/ry-cen/prizecheck/issues/1084), part of [#960](https://github.com/ry-cen/prizecheck/issues/960). The owner approved [the spec](../planning/riftbound-publishing/spec.md), which has the later slices.

**Context.** Pokémon's public pages read a folder of sanitized files and never open its database ([public-projections.md](../public-projections.md)). Riftbound has its own database and containers ([ADR 0023](0023-split-core-and-games-by-composition.md)) and needs the same for Published Decks. Three things differ. Riot hasn't answered whether Riftbound Decks may be public, so everything must stop at once if the answer is no. Riftbound's Catalog is small enough for one file. And its database is restored from nightly backups, which don't know about a take-down made after the backup.

**Decision.**

- **A folder of its own.** `RIFTBOUND_PUBLIC_DIR` names it. Only Riftbound's containers mount it, and Riftbound never reads Pokémon's setting. Without it, publishing answers 503 and the rest of Riftbound works.
- **Two files.** `current.json` holds the Published Decks, in the format Pokémon uses and written by the shared code. `cards.json`, the public card file, holds the Catalog facts and prices that every collector can already read, under public references. Neither holds an account id, a Location or an internal id.
- **The card file is written whole, after the database.** The daily card load, the picture and price switches and every start of Riftbound write it. A writer takes a lock before it reads, so an older read can't replace a newer file. A failed write never undoes a card load. It ends the job with its own exit code, 6, and the next run tries again.
- **The off switch is a row in Riftbound's database, copied into the card file.** It starts off. A missing row means off. Public pages read only the file, so if the file can't be written the script says that they are still on.
- **Normally the database is right.** It keeps every stored snapshot, so one command rebuilds both files. The nightly backup therefore covers publishing.
- **After a database restore, the public file is right.** Before Riftbound starts again, the database takes over what the file says: a Deck that isn't in the file is revoked, and one that is takes the file's version, title, visibility and snapshot. A Deck first published after the backup goes, because the database no longer knows its owner. Publishing is turned off, and only the owner turns it on.
- **A marker makes the restore safe to interrupt.** The restore leaves it in the folder before it swaps the databases, and the last step removes it. While it exists, Riftbound doesn't start on a release that knows about it, no command runs, and publishing can't be turned on. An older release may start, because publishing doesn't exist there.
- **A lost `current.json` is never replaced silently.** Nothing creates an empty one, except the rebuild that the owner runs. If it is lost during a restore, nobody can know which links were revoked after the backup, so the script says that and leaves the decision to the owner.

**Rejected.**

- **Reading public pages from Riftbound's database.** It would need no host change. But every anonymous request would then reach the database that holds Holdings and Locations, and one wrong query could show them.
- **Using Pokémon's folder.** Riftbound's container could then change Pokémon's Published Decks.
- **One record per card, fed by an outbox**, as Pokémon has. It is built for a far larger Catalog. One file needs no delivery and can't be half updated.
- **Trusting the restored database.** It would publish again what a collector took down, and nothing would show it.

**Consequences.** The card file can be older than the app for as long as its write fails, and the job reports that every day. The owner's reviewed card facts aren't in it: they ship with the code, so whoever reads the file must apply them. A restore can lose a Deck first published after the backup. Its owner can publish it again under a new link. Installing this needs a new folder and new host files on dev.
