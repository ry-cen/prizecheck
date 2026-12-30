# Publish Riftbound Decks and list them in Discover

**Status:** proposed on 2026-12-26. Nothing is approved, filed or built. Three [questions](#questions-for-raian) are open.

**Tracking:** [#960](https://github.com/ry-cen/prizecheck/issues/960), part of [#683](https://github.com/ry-cen/prizecheck/issues/683).

**Read against:** `dev` at `da67be11`. Riot's policy pages read on 2026-12-26.

## What we are building

- A collector can publish a Riftbound Deck, publish its changes, list it, unlist it and revoke it.
- Anyone with the link can open the Published Deck signed out, with card pictures.
- Riftbound gets its own Discover, at its own address. Pokémon's Discover doesn't change.
- Every public Riftbound page carries the notice that Riot asks for.

**Two things to know first.**

1. **Riot's policy asks for more than a notice.** It asks a Riftbound app for a written licence or an approved API key, and it allows only card pictures that come from Riot's own API. PrizeCheck has no licence and no key, and its pictures come from TCGplayer. See [Riot's policy](#riots-policy).
2. **Nothing in this plan reaches the public internet by itself.** The dev site is reachable only on the owner's Tailscale network ([deployment-dev.md](../../deployment-dev.md)). The deploy script refuses Riftbound on production until [#967](https://github.com/ry-cen/prizecheck/issues/967). "Signed out" on dev means a signed-out browser on that network.

The Riftbound Standard check ([#959](https://github.com/ry-cen/prizecheck/issues/959)) and prices ([#958](https://github.com/ry-cen/prizecheck/issues/958)) that this plan uses are already in the code on `dev`.

Out of scope: one social identity ([#961](https://github.com/ry-cen/prizecheck/issues/961)), Friends ([#962](https://github.com/ry-cen/prizecheck/issues/962)), the production launch (#967), and any change to what Pokémon publishes.

Already decided by the owner:

- Riftbound matches Pokémon as closely as possible.
- Standard is Riftbound's only Format, and publishing needs a `legal` result in it ([ADR 0011](../../adr/0011-publishing-needs-a-legal-target-format.md), [ADR 0029](../../adr/0029-riftbound-standard-is-its-own.md)).
- Riftbound's pictures are TCGplayer's, linked and never copied ([ADR 0020](../../adr/0020-card-art-store.md), amendment of 2026-12-21).

## What needs approval

Approving the plan approves these:

1. **Database:** one Riftbound table, `riftbound_publishing_setting`. No change to Pokémon's database.
2. **API:** eight new private routes, seven new public addresses, and two new fields on the Riftbound import review. No Pokémon route changes.
3. **Gateway:** Riftbound's public paths need no sign-in.
4. **Pictures:** TCGplayer's pictures are linked for signed-out visitors too. Your decision in ADR 0020 covered signed-in collectors.
5. **Host files:** a folder, the Riftbound Compose file and the deploy script on dev, installed by you. Production needs the new deploy script as well. See [Host changes](#host-changes).
6. **Order:** #1040 is built before slice 5. No Deck that was already deleted is still public (counted 2026-12-26), so it needs no clean-up.

## Questions for Raian

### 1. Riot's permission

Riot asks for a licence or an approved API key, and for card pictures from its own API. When do we ask?

**Recommendation:** apply now, and build slices 1 to 7 for dev while we wait. Don't turn Riftbound on in production before Riot answers.

Applying now is better than waiting for a finished page. Riot accepts "a working prototype or detailed mock-up", and the rule already covers the Riftbound pages we have. Riot can't open the dev site, so the application needs a mock-up or a recording either way.

| Answer | What changes |
| --- | --- |
| Apply now, build for dev meanwhile (recommended) | Nothing in the slices. #967 gains "Riot has approved a key" as a condition |
| Ask first, build after the answer | Work stops after slice 1 |
| Launch without a key | Nothing in the slices. The site then doesn't meet Riot's written terms, and Riot can tell you to take it down |

**What a key would bring with it.** Riot says that a key "will require your App to integrate with" its API, and that an app "may only use" assets from it. So expect to replace TCGCSV's card data and TCGplayer's pictures, unless Riot agrees otherwise. That is separate work of unknown size, because a Riftbound card is identified by its TCGplayer product id today. Riot would also have to audit later features.

**If Riot refuses,** the policy says: "If we deny you the right to use our IP, you must stop developing, publishing, or distributing your Project immediately." That would cover all of Riftbound in PrizeCheck, not only publishing. Asking makes that answer possible, but Riot can give it at any time without being asked.

Only you can apply, because the form asks for your name and contact details. Riot's free-use terms also exclude any project "that involves a business or legal entity", so apply only if you run PrizeCheck as a person and not through a company.

### 2. Search engines

Should Google be able to list Riftbound Decks, as it can list Pokémon's?

**Recommendation:** no, until Riot has answered. Riot says not to use its names "as keywords or internet search tags". I can't tell whether an ordinary page title counts.

| Answer | What changes |
| --- | --- |
| Not yet (recommended) | Listed Decks appear in Discover only. Slice 8 waits |
| Yes, as in Pokémon | Slice 8 is built after slice 6 |

### 3. Suspended collectors

If you suspend someone for abuse, #1041 can hide their Pokémon Decks but not their Riftbound ones until #961 is done. Is that acceptable on production?

**Recommendation:** no. Accept it on dev, where only people on your network can reach the site. Finish #961 and #1041 for Riftbound before production.

| Answer | What changes |
| --- | --- |
| Wait for #961 before production (recommended) | #967 gains #961 and #1041 as conditions for publishing. The switch can stay off if Riftbound itself launches sooner |
| Launch sooner | One more small slice: a script that hides one collector's Riftbound Decks by hand |

## Riot's policy

This section reports what the pages say. It isn't legal advice.

| Page | Date on the page |
| --- | --- |
| [Riftbound, Digital Tools Policy](https://developer.riotgames.com/docs/riftbound) | None shown |
| [Legal Jibber Jabber](https://www.riotgames.com/en/legal), Riot's fan-content policy | "Last Updated: August 2018" |
| [Developer portal general policies](https://developer.riotgames.com/policies/general) | "LAST UPDATED: MAY 29, 2025" |

### The notice

The Digital Tools Policy says: "Your App must include the statement specified in Section 6 of Riot's Legal Jibber Jabber in a place that's clear and easy to find." Section 6 says to "conspicuously include the following notice (e.g., on your Project's website)":

> [The title of your Project] was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.

So the notice reads:

> PrizeCheck was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.

- It appears at the bottom of every Published Riftbound Deck and of Riftbound's Discover, as text, signed in or out.
- It uses no Riot logo.
- It never says that Riot approved anything. The Digital Tools Policy says: "You can't state or imply that you or your App are endorsed or sponsored by Riot".
- **Today no Riftbound page has it.** A search of `web/src` finds "Not endorsed" on two Pokémon pages only. The policy asks this of the whole app, so slice 5 also adds the notice to the Riftbound app's Settings page.

**A second notice comes with a key.** The Digital Tools Policy says that an app with a key must follow the general policies too. Those ask for different words, "in a location that is readily visible to players":

> [Your product] isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.

This plan shows the first notice only. If Riot grants a key, both show.

### What the policy limits

DTP is the Digital Tools Policy, LJJ is Legal Jibber Jabber, and GP is the general policies.

| What Riot says | PrizeCheck today | Effect on this plan |
| --- | --- | --- |
| DTP: "you'll need either a written license from us or a valid App-specific API key" | It has neither | [Question 1](#1-riots-permission) |
| DTP: "Your App may only use Riftbound assets (including cards) provided by the Riot API. No external or unofficial materials." | Cards come from TCGCSV. Pictures come from TCGplayer | Question 1. A public page shows both to more people |
| LJJ: "We prohibit the use of our IP in games and apps." | It is an app that uses Riot's IP | Question 1. A licence or a key is the way Riot gives permission |
| LJJ: without a licence, "you may not use any of our logos or trademarks anywhere in your Project or on any website" | It uses the name "Riftbound" and no logo | Question 1. The public addresses and titles would show the name too |
| LJJ: "You may not use our trademarks or names related to our IP as keywords or internet search tags." | Riftbound pages sit behind sign-in | [Question 2](#2-search-engines) |
| GP: "All products must be registered in, and audited by Riot Games", and so must "Any new features or changes" | Not registered | After a key, each later feature needs Riot's audit |
| DTP: "All Riftbound cards must display the official English text" | The pictures show it, and the app's card details add it | The public page shows it in the picture only. A card with no picture shows none |
| DTP: "you may not modify or alter that format", custom ban lists included | Standard follows Riot's own rules and bans | None, while the rules file is kept up to date |
| DTP: cards not yet in an official format may be shown "as long as you clearly label them as previewed and unreleased" | Unreleased cards carry no label | A Deck that holds one isn't legal, so it can't be published |
| LJJ: "strictly for noncommercial" use | No ads and no payments | None today |

**A caution about statistics.** The DTP forbids "publishing or retaining metagame-defining data", such as "play rates for certain decks or cards". It lists this among rules for apps that simulate play, and PrizeCheck doesn't. This plan still keeps popularity counts out of Discover, because Pokémon's has none either.

In favour of the plan, the DTP lists "Deckbuilders" and "Card libraries" as approved uses. It also says that deck managers are "generally encouraged because we want players to be able to theorycraft, deckbuild, and share their latest brews". Riot can still refuse or withdraw permission: "We may grant, deny, or even revoke API keys at our sole discretion."

The limits on keys, names and pictures already apply to the Riftbound pages on dev. Publishing doesn't create them. It raises what is at stake, because strangers can open the pages once Riftbound is on production.

## How Pokémon does it

| Part | How it works | Riftbound |
| --- | --- | --- |
| Command | `core/publications/publish.py` `mutate` writes a row and a sanitized snapshot to a private outbox, then replaces the public file. A failed file write is retried before the next command | Shared |
| Gate | `require_legal` works out the result inside the command's transaction and refuses anything but `legal` with `409 TARGET_FORMAT_NOT_LEGAL` | Same rule, Riftbound's own check |
| Snapshot | The Deck List's lines, never its Holdings (`publications.py` `snapshot`) | Same, with Riftbound's fields |
| Public store | `current.json`, one file in `PUBLIC_PROJECTION_DIR`. Public reads open it and never PostgreSQL | Same code, its own folder |
| Card facts and prices for public pages | A second store of records, kept up to date through a database outbox | One small file. See [The public card file](#the-public-card-file) |
| Discover | Lists Listed Decks that are legal today, newest first, 30 to a page. Since [#1067](https://github.com/ry-cen/prizecheck/pull/1067) each API process keeps worked-out tiles until the Deck, the records, the rules or the day's rule window change | Same rules and answer |
| Gateway | `/api/public/` is an anonymous `GET`: no session lookup, no identity forwarded, 120 reads a minute per visitor (an IPv4 address or an IPv6 /64 network), and 600 for pictures | Same rule, under `/api/riftbound/public/` |
| Pages | `/published/<token>` and `/discover` | `/riftbound/published/<token>` and `/riftbound/discover` |

## What people see and can do

### The collector

The deck builder and the Decks list gain **Publish**, which opens Pokémon's dialog with Pokémon's words.

| Action | What happens | Needs a legal Deck |
| --- | --- | --- |
| Publish | The collector types a public title. The Deck gets an unguessable link. It starts Unlisted | Yes |
| Republish | The same link shows the current Deck List and title. The version goes up by one | Yes |
| List in Discover | The Deck can appear in Discover | No, but Discover shows it only while it is legal |
| Make Unlisted | The Deck leaves Discover on the next request. Its link still works | No |
| Revoke | The link stops working for good. Publishing again makes a new link | No |

- Editing the Deck List never changes the public page. Only Republish does.
- When the Deck isn't legal, Publish is disabled and the dialog says why, as in Pokémon. An unknown result also blocks it.
- The title field starts empty, as in Pokémon. It never fills in the private Deck name.
- The owner, signed in on their own Published Deck, gets the owner bar: List, Make Unlisted and Revoke.
- `GET /api/riftbound/publications` finds the collector's publications even after a Deck is deleted.

### A visitor

A visitor needs no account.

- **Published Deck.** The title, the publish date, the Standard result, the card count and the cards with pictures, grouped as the Riftbound deck builder groups them: Legend, Champion Units, Units, Gear, Spells, Battlefields and Runes. Views are Spread, Stacked and List. A card opens a read-only popup. The page has prices, **Share** and the notice. **Buy on TCGplayer** and **Copy to my Decks** follow in slice 7.
- **Discover.** Listed, legal Decks, newest first, with search by title or card name. A tile shows the Legend's picture, the title, the date and the cost. There is no Format filter, because Riftbound has one Format.
- **Signing in** from either page returns to that page.
- No page shows who published a Deck. It also doesn't say that this is withheld.

### When something is wrong

| Case | What a visitor sees | What the collector can do |
| --- | --- | --- |
| Revoked, unknown or malformed link | The "unavailable" page, the same for all three | |
| The Deck stops being legal (a ban, a rotation, a corrected fact) | The page stays, with today's result. The Deck leaves Discover, and returns by itself if it becomes legal again | Unlist or revoke, but not republish |
| Riftbound's API is down | "Couldn't load this Deck" with **Try Again**, never "not found". Pokémon is unaffected | Retry. A command with no answer keeps its key and applies once |
| Riftbound is off on the host | 404 for every Riftbound page and API path | Nothing. Decks and publications stay stored, and the same links work when Riftbound is back on |
| Publishing is off (the [switch](#the-off-switch)) | The "unavailable" page for every Riftbound link and for Riftbound's Discover | Revoke and Make Unlisted still work. Publish is hidden |
| The public store is missing or broken | An error with **Try Again**, never an empty Discover | Commands answer 503 and change nothing public |

## Keeping the two games apart

**Addresses.** The game is in the path, so nothing has to look a link up to learn its game.

| Page | Pokémon, unchanged | Riftbound |
| --- | --- | --- |
| Published Deck | `/published/<token>` | `/riftbound/published/<token>` |
| Discover | `/discover` | `/riftbound/discover` |
| API | `/api/public/...` | `/api/riftbound/public/...` |

- A Riftbound token on Pokémon's address answers Pokémon's ordinary 404, and the reverse. No page guesses the other game.
- The gateway chooses the backend from the path. It already refuses any path that reads as both games (`riftboundTargetRefused` in `auth/src/server.ts`).
- Each game has its own database, its own public folder and its own process. The two processes share no store.
- Every stored Riftbound snapshot says `"game": "riftbound"`. A Riftbound reader refuses a snapshot without it. Pokémon's model forbids unknown fields, so it refuses a Riftbound snapshot. A wrongly set folder therefore gives an error, never the other game's Deck.
- The header's game switch goes between `/discover` and `/riftbound/discover` when Riftbound is on. Page titles read "Discover · Riftbound · PrizeCheck".

An address shared by both games was rejected. It would need Pokémon's API, or the gateway, to know about Riftbound's Decks, and it would change Pokémon's public answers.

**Search engines and the sitemap.** Pokémon's Listed Decks are indexed and appear in `/sitemap.xml`, which Pokémon's API writes. This plan starts Riftbound with neither. Its public pages and their data say `noindex, nofollow`, Listed or not, and no sitemap names one. Riot's rule on search tags is the reason. [Question 2](#2-search-engines) asks whether to change that later.

**Sharing.** **Share** copies the page's address. No link preview is written into the page, as in Pokémon, because every page is one static file. A shared link previews as "Riftbound · PrizeCheck", with no Deck name or picture.

### Invite Links

An Invite Link belongs to a collector, not to a Deck or a game. It lets someone send a Friend Request (`CONTEXT.md`). It is `/invite/<token>`, and only Pokémon's backend answers it.

- Publishing neither creates nor reads one. A Published Deck's link is a separate token and can't be used as an invite.
- The Riftbound app serves no Friends routes, so no Riftbound Invite Link exists. An `/invite/<token>` address always resolves to Pokémon's records.
- [#961](https://github.com/ry-cen/prizecheck/issues/961) will make Friends shared by both games. An Invite Link then still needs no game in its address. This plan adds nothing that #961 would have to undo: a publication stores the account id only, never a Handle or a Display Name.

## Privacy

### What the public page exposes

These two tables are the whole list. The first is the snapshot. Its model names each field, and anything else is refused when the snapshot is written.

| Field | Meaning | Where it comes from |
| --- | --- | --- |
| `game` | Always `riftbound` | Fixed |
| `title` | The public title | Typed by the collector. No markup or links, 120 characters at most |
| `version` | How many times it was published | Counter |
| `published_at` | When this version was published | Clock |
| `target_format` | Always `standard` | Fixed |
| `total` | How many cards | Sum of the lines |
| `cards[].name` | The Printing's name, with its version label | Catalog |
| `cards[].set_name`, `set_code`, `collector_number` | Printed set and number | Catalog |
| `cards[].finish` | `normal`, `foil`, `metal`, or `unspecified` for a card whose finish the source hasn't named | Catalog |
| `cards[].card_types`, `domains` | For grouping | Catalog |
| `cards[].quantity`, `position` | The Deck List's count and order | Deck List |
| `cards[].edition_ref`, `printing_ref` | Random public references of the card, the same for every collector | Catalog (`public_ref`) |
| `cards[].image_url`, `large_image_url` | Picture addresses, added when read and never stored | [Pictures](#card-pictures-while-signed-out) |

The other public answers hold only these fields. Each one that belongs to a Deck also repeats its `version` and `digest`, a hash of the snapshot.

| Answer | Fields |
| --- | --- |
| Standard result | `format`, `status`, `issues[]` (`code`, `reason`, `kind`, `effect`, and the affected `edition_ref`s as `lines`), `notes`, `evaluated_on`, `disclaimer` |
| Cost | `status`, `reason`, `amount`, `display_amount`, `currency`, `total_copies`, `priced_copies`, and per `edition_ref` a `status`, `amount` and `display_amount`. No price time |
| Discover | Per Deck: `url`, `title`, `total`, `published_at`, the Legend's name and picture as `featured_name` and `image_url`, and `cost` (`amount`, `priced_copies`, `total_copies`). Then `next_cursor` |
| Buy | For the main list and again for `foil`: `status`, `url`, `fallback_reason`, `text`, `inline`, `byte_length`, `lines[]` (`quantity`, `text`, `less_specific`), `line_count`, `less_specific_count`, `total_copies`. The links hold TCGplayer product ids |
| Picture | A redirect to TCGplayer |

**Discover leaves out one field that Pokémon has.** Pokémon answers `revision`, a counter that rises with every publish command, Unlisted ones included. Anyone can watch it to see how much collectors publish. Riftbound's answer omits it, and its cursor holds a hash of the Listed Decks instead. So an Unlisted publish changes nothing in Discover, and doesn't restart anyone's paging.

**What the collector gives away by publishing:** the Deck List with its order, the title, and the time of the last publish. Pokémon's dialog says that anyone with the link can view it, but only after publishing. Riftbound's says it before, too.

### What stops private data getting out

| Private data | What stops it |
| --- | --- |
| Locations and Holdings | The snapshot query reads `deck_list_line` and Catalog tables only. It joins no `holding`, and reads `location` only to check that the collector owns the Deck. The same Deck List gives the same cards whether the collector owns all of them or none |
| The private Deck name | Never read into the snapshot. The title is typed |
| Handle, Display Name, email, account id | No field for them. `deck_publication.owner_id` stays in the database |
| Internal ids of the Deck, its Editions and Printings | Replaced by public references. The Standard check's `issues[].lines` hold Edition UUIDs in the private answer, and the public answer maps them to `edition_ref` |
| Want List, Loans, Trades | Never read |
| Who is looking | The gateway drops cookies and identity on public paths. The page asks a private route who owns the Deck only when signed in, and the answer never enters a public response |

**Four checks hold this in place:**

1. **An allowlist when writing.** The stored snapshot is built through a model with `extra='forbid'`. No code passes a database row through.
2. **An allowlist when answering.** Public routes return declared models only.
3. **No database behind public routes.** They read two files. A test makes every database connection fail and expects every public route to answer.
4. **A search for planted values.** A test publishes a Deck whose collector has a planted value in the Location name, Deck name, Handle, Display Name and account id, plus known UUIDs. It then searches every public answer and both files for each value.

**Links and logs.** The link is the only secret of an Unlisted Deck.

- nginx keeps no access log, and the gateway's log writes route names, never an unknown path. A test covers the new Riftbound paths.
- Pictures load from TCGplayer after a redirect. The `img` tags get `referrerPolicy="no-referrer"`, so TCGplayer never receives the Deck's address. TCGplayer does see the visitor's IP address, as it does for signed-in collectors today.

## Storage

### Private: no new publication table

Riftbound's database already has `deck_publication` and `publication_command`, with their indexes. They came with the shared baseline (`migrations/core/000_baseline.sql`) and are unused. They hold the token, account, Deck, title, version, visibility and revoked flag, and the outbox. Nothing needs to change in them.

### Public: a folder of Riftbound's own

A folder on the host, `riftbound-public`, holds two files. `riftbound-api` and `riftbound-tools` mount it. Pokémon's containers don't.

| File | Holds | Written by |
| --- | --- | --- |
| `current.json` | The snapshots and their visibility, in the format Pokémon uses | Publication commands |
| `cards.json` | [The public card file](#the-public-card-file) | The daily card load and the switches |

- The setting is `RIFTBOUND_PUBLIC_DIR`, passed to the shared code as an argument. Riftbound's code never reads `PUBLIC_PROJECTION_DIR`, so without the setting its publishing routes answer 503, and never use Pokémon's folder. The rest of Riftbound still starts.
- **The folder can be rebuilt from the database.** `publication_command` keeps every stored snapshot, and `deck_publication` says which are revoked. `scripts/riftbound_public_store.py rebuild` writes both files again. The nightly Riftbound database backup therefore covers publishing, with no new archive. The same command creates the files on a new host.
- Rebuild takes the store's writer lock before it reads the database. It starts the store's revision from the clock, so it never repeats an earlier one.

**After a database restore, nothing a collector took down may come back.** An older backup doesn't know about a revoke, a Make Unlisted or a republish that came after it. The public file still on the host does, so the file wins. `riftbound-restore` runs `rebuild --after-restore`, after the migrations and before Riftbound starts. It does this:

1. It turns publishing off. The restored switch isn't trusted.
2. For each Deck the restored database calls published, it looks in the public file. If the file doesn't hold the Deck, it marks the Deck revoked in the database. If the file does, it copies the file's version, title, visibility and snapshot into the database.
3. It marks every old command in the outbox as delivered, so none can replay.
4. It writes the files again. A Deck first published after the backup is gone from both, because the database no longer knows its owner.
5. It prints what it changed. The owner checks, then turns publishing on.

`riftbound-restore` leaves a marker before it swaps the databases, and removes it when these steps succeed. While the marker is there, every start of Riftbound runs the steps first and doesn't start without them. A restore that fails halfway therefore can't bring a link back later.

If the public file is lost as well, nothing records the later changes. The script says so and names the backup's time, and publishing stays off until the owner decides.

**Rejected: serve public pages from Riftbound's PostgreSQL.** It would avoid the host change. But then every anonymous request would reach the database that holds Holdings and Locations, and one wrong query could expose them. [public-projections.md](../../public-projections.md) rules this out for Pokémon.

**Rejected: Pokémon's folder.** Riftbound's container would gain write access to Pokémon's published Decks. The dev host also swaps that folder when it loads a staging copy.

### The public card file

The Standard result, prices and pictures on a public page must follow today's cards, not the day of publishing. Pokémon keeps one record per card in a shared store, fed by a database outbox. Riftbound has about 1,713 Printings and 2,322 Editions, so one file is enough. I estimate it below 1 MB.

```json
{"format": 1, "generation": "<sha-256 of the rest>", "enabled": true, "pictures": true,
 "cards": {"<identity_key>": {"name": "", "card_types": [], "domains": null, "tags": [], "unique": false,
                              "printings": [["<set id>", "<number or null>"]]}},
 "printings": {"<printing_ref>": {"card": "<identity_key>", "held": false, "product_id": "652772"}},
 "editions": {"<edition_ref>": {"printing_ref": "", "finish": "normal", "amount": "0.07"}}}
```

- It holds Catalog facts and prices only. Every collector can already read them in the app.
- A null fact is unknown, and an empty list means none. The Standard check treats the two differently.
- `cards` holds the active Catalog, as the private check reads it. `printings` and `editions` also keep cards that left the Catalog, as private prices and pictures do.
- `product_id` stays when `pictures` is off, because Buy needs it.
- The daily load writes the file after its price step, in one replacement. If the write fails, the old file stays and the job exits with a new code, 6: the cards and prices loaded, and the public file was not written. If the price step failed too, the job exits 5 and names both.
- `scripts/riftbound_pictures.py` and `scripts/riftbound_prices.py` write the file too. Without that, turning pictures off would leave them on public pages.
- **Every start of Riftbound by the deploy script writes it again.** An older release's switches change the database only, so after a rollback and a return the file could show pictures the owner had turned off.
- A writer takes a file lock first and then reads the database in one snapshot. An older read can't replace a newer file.
- The owner's reviewed facts live in the code. The file holds the uncorrected facts, and the reader applies the corrections. A deploy with new corrections therefore takes effect at once.
- The public Standard check runs `evaluate_format`, the function the private check uses, on these facts. A card missing from the file is unknown, so its Deck leaves Discover.

### Database change

One migration, at the next free number when it is built (`013` today):

```sql
CREATE TABLE riftbound_publishing_setting (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO riftbound_publishing_setting DEFAULT VALUES;
```

It is off by default, so every slice can ship without showing anything.

### The off switch

`scripts/riftbound_publishing.py off` clears the row and writes `cards.json` with `"enabled": false`.

- From the next request, every public Riftbound route answers 404, Discover's included, and both pages show "unavailable". No restart is needed.
- Publish, Republish and List answer `409 PUBLISHING_OFF`. Copy to my Decks answers 404, because it reads the public store.
- Revoke and Make Unlisted keep working.
- Turning it on again brings back every link. Nothing is deleted.
- If the file can't be written, the script says so and exits with an error, because public pages are then still on. The fallback is to turn Riftbound off on the host.

## Card pictures while signed out

**Today they don't work signed out.** A Riftbound picture's address is `/api/riftbound/art/<printing id>/<size>`. The gateway needs a session for it. It also contains the Printing's internal id. Behind it, the API answers a redirect to TCGplayer's own server.

**The change** is a public address with the public reference: `GET /api/riftbound/public/art/<printing_ref>/<size>`. It reads `cards.json`, answers a redirect to the same TCGplayer address, and works with no session. The gateway passes on only a redirect of TCGplayer's exact picture shape (`ART_LINK`), as it does today.

- **Does it work?** Yes for a sample. On 2026-12-26 I fetched `product/652772` in both sizes with no cookie and no referrer, and TCGplayer answered 200 to both.
- **What it costs.** Our server sends one small redirect per picture and stores nothing. TCGplayer's server sends the picture: 15 KB for the small one I fetched and 48 KB for the large. A page with 30 different cards is therefore about 30 redirects from us and 0.5 MB from TCGplayer.
- **Limits.** Pictures use the gateway's 600 a minute per visitor. A Discover page asks for 30 and a Deck page for about 30.
- **A product with no picture** shows "Artwork unavailable", as in the app.
- **The risk.** TCGplayer could block or change these addresses at any time. Riot's policy also allows only pictures from its own API. If Riot grants a key, pictures would move to Riot's source.

A redirect was chosen over putting TCGplayer's address straight into the answer, because our own address lets the switch turn pictures off. A browser may keep the public redirect for five minutes, so a page that is already open can show pictures that long after they are turned off. The signed-in route keeps its redirect for a day, and this plan doesn't change that.

## API and gateway changes

Addresses are the browser's. The backend sees them without `/riftbound`.

**Private routes**, signed in. Requests, answers and refusals are Pokémon's.

| Route | Does |
| --- | --- |
| `GET /api/riftbound/decks/{deck_id}/publication` | The Deck's publication, with a new field `enabled` |
| `POST`, `PUT`, `DELETE /api/riftbound/decks/{deck_id}/publication` | Publish, republish, revoke |
| `PATCH /api/riftbound/decks/{deck_id}/publication/visibility` | List or unlist |
| `GET /api/riftbound/publications` | The collector's publications |
| `DELETE /api/riftbound/publications/{token}`, `PATCH .../{token}/visibility` | The same two actions by token, for a deleted Deck |
| `POST /api/riftbound/decks/import/review` (exists) | Gains `publication` and `version`, for Copy to my Decks |

The refusal for a Deck that isn't legal carries Riftbound's own Standard result, which differs from Pokémon's in shape.

**Public routes**, all anonymous `GET`.

| Route | Answers |
| --- | --- |
| `/api/riftbound/public/decks/{token}` | The snapshot |
| `/api/riftbound/public/decks/{token}/versions/{version}/format-checks` | Today's Standard result |
| `/api/riftbound/public/decks/{token}/versions/{version}/cost` | The cost |
| `/api/riftbound/public/decks/{token}/versions/{version}/exports/tcgplayer` and `.txt` | Buy, with `list=main` or `foil` |
| `/api/riftbound/public/discovery` | Discover, with `q` and `cursor` |
| `/api/riftbound/public/art/{printing_ref}/{size}` | The picture's redirect |

As in Pokémon, a republish between two reads answers 409, a revoke answers 404, and an unreadable store answers 503. The cost route sets its own three-second limit, as Riftbound's private price routes do, because the gateway's signed limit uses a key Riftbound must never hold.

**Gateway** (`auth/src/server.ts`):

- Treat a Riftbound path as public when the path its backend will read starts with `/api/public/`: no session, no identity, `GET` only, and the same limits. Riftbound gets its own two counters, so reading its pages never uses up a visitor's Pokémon allowance.
- Pass on the picture redirect for the public Riftbound picture path.
- Add the public `.txt` file to Riftbound's allowed downloads.

Pokémon's branch keeps its behaviour. No new setting is needed.

**Web server.** `deploy/docker/nginx.conf` serves Riftbound's page at `/riftbound` alone. It gains `/riftbound/discover` and `/riftbound/published/<token>`, behind the same "is Riftbound on" check. `scripts/release_runtime.py` and `web/vite-riftbound-plugin.ts` copy that rule and change with it. This file ships inside the web image, so it isn't a host change.

## Host changes

Slice 2 needs these, and the owner has to install them. No other slice needs any.

| File or folder | Change |
| --- | --- |
| `compose.riftbound.yml` (dev) | Mount `riftbound-public` in `riftbound-api` and `riftbound-tools`, and set `RIFTBOUND_PUBLIC_DIR` |
| `<data dir>/riftbound-public` (dev) | New folder, made by the script's `setup` with the API's owner and mode 700 |
| `prizecheck-deploy.sh` (dev and production) | Create the folder. Accept exactly this mount and setting: today `riftbound_model_problem` refuses every mount on a Riftbound service, and the general mount check refuses unknown folders. Write `cards.json` before each Riftbound start. Run `rebuild --after-restore` in `riftbound-restore`, with its marker. In the smoke check, ask `riftbound-api` directly for a link that doesn't exist, and accept only 404. That holds in every slice, with publishing on or off, and a broken folder answers 503 |

**On dev,** before the first deploy of slice 2:

1. Copy `prizecheck-deploy.sh` and `compose.riftbound.yml` from the commit you will deploy.
2. Run the script's `setup`, which makes the folder.
3. Deploy.
4. Run `riftbound_public_store.py rebuild` once through `riftbound-tool`, which creates `current.json`.

No deploy creates `current.json` by itself, because that would hide a lost file. Without step 4, publishing answers 503.

If the files don't match the commit, the deploy script refuses the whole deploy, Pokémon's included.

**On production,** nothing runs differently and no folder is made while Riftbound is refused there. But production uses the same deploy script, and its deploy also refuses a script that doesn't match the release. So the first release to `main` that contains slice 2 needs the script reinstalled first. The release pull request must say so.

**Riftbound's own rollback.** If a Riftbound release fails to start, the script starts Riftbound's last good release instead. That release may not have `riftbound_public_store.py`. The script therefore checks for it first and skips the step when it is missing, as `restore_rules` does for its own script today.

No new secret, port, timer or firewall rule is needed. `riftbound-api` still gets no internet access.

## Which code is shared

| Code | Today | Change |
| --- | --- | --- |
| `core/publications/publish.py` | Opens Pokémon's database (`from app.db import connect`) and picks the store itself | Takes `connect` and the store as arguments. Pokémon passes today's. `mutate` also takes a check that runs for every action, because today it calls the game only for publish and republish. Riftbound uses it to refuse List while publishing is off |
| `core/publications/public_projection.py` | Reads `PUBLIC_PROJECTION_DIR` | Takes the folder as an argument. Pokémon passes today's setting |
| `core/publications/discovery.py` | Signs cursors with `INTERNAL_AUTH_SECRET`, puts the store's revision in them, and answers every error with `index, follow` | Takes the key, the store, the headers and the value a cursor is tied to as arguments. Pokémon passes the revision, as today |
| The eight private routes in `games/pokemon/publications/publications.py` | Pokémon's file | Riftbound writes its own thin routes over the shared `mutate`. Pokémon's stay |
| `public_deck.py`: path checks, version checks, the second read before an answer | Pokémon's file | The parts that name no Pokémon model move to core |
| `PublishDialog.tsx`, `OwnerBar.tsx`, and `RevokeControl.tsx` inside them | The first two import Pokémon's client | All three move to shared web code. The first two take the game's client |
| `PublishedDeckPage.tsx`, `DiscoverPage.tsx` | Pokémon's groups, exports and formats throughout | Riftbound gets its own pages, built from the shared `PublicLayout`, `CopyTile` and `CardPopup` |

Riftbound's code goes in `api/app/games/riftbound/publications/` and imports nothing from Pokémon ([ADR 0023](../../adr/0023-split-core-and-games-by-composition.md)).

**Pokémon stays the same**, and these prove it:

- the API snapshots in `api/tests/api_contract/` are byte-identical;
- the publishing, Published Deck and Discover tests pass with only imports and patch targets changed;
- stored commands still replay (`api/tests/replay_fixtures/publish.json` and `republish.json`), and an old Discover cursor still works;
- `check_python_boundaries.py` and `check_bundle_boundary.py` pass.

**One difference on purpose.** Pokémon's readers refuse a stored snapshot with a field they don't know. After a rollback, one newer Deck can therefore stop Discover for everyone ([public-projections.md](../../public-projections.md) describes it three times). Riftbound's reader ignores an unknown field and never returns it. List and Make Unlisted, which check the stored snapshot too, use the reader. The writer still refuses an unknown field.

**Discover's kept tiles.** Riftbound follows #1067. Each process keeps a Deck's worked-out tile under the token, version, content digest, `cards.json` generation, rules and code digests, and today's date. Each request reads the Listed Decks first, so an unlisted or revoked Deck is gone from the next answer.

## How this fits the neighbouring tickets

- **[#1040](https://github.com/ry-cen/prizecheck/issues/1040), deleting a Deck.** Deleting a Deck runs one shared function (`core/decks/deck_deletion.py`), and #1040 makes it unpublish the Deck first, in every game whose runtime names its public store. **Slice 5 must set `public_store` in Riftbound's `GameRuntime`** and show the shared `DeleteLinkNotice` in Riftbound's delete dialog; until the store is set, deleting a Riftbound Deck that has a publication fails and changes nothing. **Build #1040 after slice 1 and before slice 5**, so it is written once against the shared code and no Riftbound Deck is ever left public by a delete.
- **[#1041](https://github.com/ry-cen/prizecheck/issues/1041), suspended collectors.** Suspensions are made in Pokémon's database. Riftbound's database has its own unused copy of the column, and its API can't read Pokémon's. So #1041 can hide Pokémon's Decks but can't reach Riftbound's until #961 shares suspensions. Until then the only controls for one collector's Riftbound Decks are the switch for all of them, or turning Riftbound off. See [question 3](#3-suspended-collectors).
- **[#961](https://github.com/ry-cen/prizecheck/issues/961), one social identity.** Publications are keyed by the account id, which is already the same in both games. No Handle is stored, so #961 has nothing to migrate here.
- **[#967](https://github.com/ry-cen/prizecheck/issues/967), production.** Before launch it needs answers to questions 1 and 3, and the folder and Compose changes made for production.

## Build slices

Each slice is one pull request to `dev` with an independent review. None is filed.

| Slice | Needs | Database | Host | Turn it off |
| --- | --- | --- | --- | --- |
| 1. Share the publishing code | Nothing | | | Revert |
| 2. Public folder, card file and switch | 1 | `013` | Yes | It shows nothing |
| 3. Publish API | 2 | | | Switch |
| 4. Public API, gateway and pictures | 3 | | | Switch |
| 5. Publish dialog, public page and notice | 4, and #1040 | | | Switch |
| 6. Discover | 5 | | | Switch |
| 7. Buy and Copy to my Decks | 5 | | | Switch |
| 8. Search engines, only if approved | 6, question 2 | | | Revert |

Slices 6 and 7 can be built side by side. The switch stays off on dev until slice 5 is deployed and the owner turns it on. **List in Discover** arrives with Discover, in slice 6, so nobody can list a Deck before there is a page to list it on.

**Rolling the app back** needs no database step at any slice. The previous release ignores the table, the folder and the files. Before slice 5, a Riftbound link opens Pokémon's "not found" page, so going back past it takes the public pages away. The same links work after the return. [Host changes](#host-changes) covers Riftbound's own last good release.

### 1. Share the publishing code

The core changes in [Which code is shared](#which-code-is-shared). No behaviour changes.

- [ ] The four proofs listed there pass.
- [ ] The shared functions run against a database, folder and key passed to them. No module in `core/publications` that Riftbound uses imports `app.db` or reads `INTERNAL_AUTH_SECRET`.
- [ ] Two stores in one process never answer with each other's Decks.

**Tests:** `test_publications.py`, `test_publish_gate.py`, `test_discovery.py`, `test_discover_listing.py`, `test_discover_kept_tiles.py`, `test_public_deck.py`, `test_projection_records.py`, `test_cursor_cross_endpoint.py`.

### 2. Public folder, card file and switch

Migration `013`, `cards.json`, `scripts/riftbound_publishing.py`, `scripts/riftbound_public_store.py`, the job's new step, and the host files.

- [ ] A card load writes a file whose facts give the same Standard result as the private check for a legal, a not legal and an unknown Deck.
- [ ] Prices match the private price route for a Normal, a Foil, a Metal and an unpriced Edition.
- [ ] A card with no known finish, a card with an unknown fact and a card that left the Catalog are each in the file as described.
- [ ] Turning pictures or prices off changes the file at once. With pictures off, `product_id` stays. A failed write exits with an error and leaves the old file whole.
- [ ] Two writers at once leave the newer data.
- [ ] A failed write in the daily job keeps the new cards and prices, exits 6, and is tried again on the next run, even when the source has published nothing new.
- [ ] `rebuild` on an empty folder restores every active publication with its visibility, and no revoked one. A command that runs at the same time isn't lost.
- [ ] A backup is taken. Then one Deck is revoked, one is made Unlisted, one is republished with a new title and cards, and one is published for the first time. After a restore of that backup, the first stays revoked, the second stays Unlisted, the third shows only its new title and cards, the fourth is gone, and publishing is off. A later plain `rebuild` changes none of this.
- [ ] A restore that fails after the swap can't start Riftbound until its steps have run.
- [ ] The four install steps on a host without the folder leave publishing ready to turn on. A deploy that finds `current.json` missing later says so and doesn't create it.
- [ ] After a restore with the public file lost, publishing is off and the script says that later revokes are unknown.
- [ ] Riftbound starts from a release without the new scripts. After a return from one where pictures were turned off, they are off on public pages too.
- [ ] The file holds no account id, Deck, Location or internal UUID.
- [ ] The deploy script accepts exactly the new mount and still refuses any other mount, Pokémon's folder and Pokémon's keys. With Riftbound off, a deploy runs the same steps as before.
- [ ] The local and test stacks set `RIFTBOUND_PUBLIC_DIR`. Without it, publishing answers 503 and the rest of Riftbound works.
- [ ] The dev runbook covers the install steps, the switch, `rebuild`, a restore and exit code 6. The production guide says that this release needs the new script.

**Tests:** `test_riftbound_catalog_job.py`, `test_riftbound_migrate.py`, a new `test_riftbound_public_cards.py`, and the tooling tests for Compose and the deploy script.

### 3. Publish API

The eight private routes and their generated client. No screen changes.

- [ ] Publish, republish, list, unlist and revoke work, each repeated with the same key without a second effect.
- [ ] A not legal and an unknown Deck are refused with the result, and nothing is written. Unlist and revoke still work for them.
- [ ] A Deck List edit or a card load during a publish can't make the check and the snapshot disagree.
- [ ] A failed file write answers 503, and the next command completes it. A revoke is never undone by an older publish.
- [ ] Another collector's Deck or token answers as a missing one does.
- [ ] A legal Deck with a card of unspecified finish publishes.
- [ ] The stored snapshot is the same whether the collector owns every card or none, apart from the time.
- [ ] With the switch off, Publish, Republish and List answer `409 PUBLISHING_OFF`. Revoke and Make Unlisted work.
- [ ] `riftbound_contract/` lists the new routes, and `test_riftbound_decks.py` no longer expects publication routes to be missing.

**Tests:** a new `test_riftbound_publications.py`, following `test_publications.py` and `test_publish_gate.py`.

### 4. Public API, gateway and pictures

The snapshot, Standard result, cost and picture routes, and the gateway rule.

- [ ] Every route answers signed out, with every database connection made to fail.
- [ ] No session, a forged cookie and a valid cookie give the same answer through the real gateway, and Riftbound receives no identity header.
- [ ] The search for planted private values finds none in any public answer or either file.
- [ ] Each answer has exactly the fields in [What the public page exposes](#what-the-public-page-exposes).
- [ ] Any method but `GET` is refused with 405. Reads over the limit answer 429, and don't count against Pokémon's limit.
- [ ] A Riftbound token on Pokémon's route and a Pokémon token on Riftbound's both answer 404. A snapshot copied into the other game's store answers 503.
- [ ] A path that hides `public` behind dots or an encoded slash never skips the session check of a private route.
- [ ] A picture loads with no session. Only TCGplayer's picture address shape is passed on.
- [ ] A ban added to the rules changes the public result without a republish.
- [ ] A snapshot with an unknown field still loads, and the field isn't returned.
- [ ] No token appears in the gateway's log or the API's.
- [ ] With the switch off, every route answers 404 from the next request.
- [ ] Pokémon's gateway tests pass unchanged.

**Tests:** a new `test_riftbound_public_deck.py`, `riftbound-gateway.test.ts`, and `public-reads.test.ts`.

### 5. Publish dialog, public page and notice

The dialog, `/riftbound/published/<token>`, the notice and the web-server addresses.

- [ ] A browser test publishes a legal Deck and opens the link in a signed-out browser. Pictures, groups, the Standard result and prices show, at 1280 and 390 pixels wide.
- [ ] The notice shows the exact text of the first notice, signed in and out, and on Riftbound's Settings page.
- [ ] The dialog says before publishing that anyone with the link can view the Deck.
- [ ] Republish works from the dialog, and Revoke from the dialog and the owner bar. A visitor sees no owner bar.
- [ ] A revoked link shows "unavailable". A stopped API shows **Try Again**.
- [ ] Signing in from the page returns to it.
- [ ] The answer and the page say `noindex, nofollow`, Listed or not.
- [ ] With Riftbound off, the address is a 404 from nginx, the local release server and the dev server.
- [ ] A signed-out visitor doesn't download the deck builder's code. Pokémon's pages hold no Riftbound code.
- [ ] No page shows a source name or an internal reason, except the notice.
- [ ] Pictures send no referrer.
- [ ] Pokémon's publishing browser tests pass with the shared dialog.

**Tests:** a new `riftbound-published-deck.spec.ts`, `publications.spec.ts`, `published-deck.spec.ts`, `test_proxy_config.py`.

### 6. Discover

`GET /api/riftbound/public/discovery`, `/riftbound/discover`, and **List in Discover** and **Make Unlisted** in the dialog and the owner bar.

- [ ] Only Listed Decks that are legal today appear, newest first, 30 to a page.
- [ ] A Deck that is unlisted, revoked or no longer legal is gone from the next answer, on every API process. It comes back when it is legal again.
- [ ] The page works signed in and out, at 1280 and 390 pixels wide. It shows the notice, says `noindex, nofollow`, and signing in from it returns to it.
- [ ] An Unlisted publish or revoke changes nothing in the answer, its cursor included. Its errors say `noindex, nofollow` too.
- [ ] With publishing off, the page shows "unavailable".
- [ ] Search finds a title and a card name. A cursor from an older list answers 409, and the page starts again.
- [ ] A Pokémon cursor is refused here, and a Riftbound one there.
- [ ] No Riftbound Deck appears in Pokémon's Discover or `/sitemap.xml`, and the reverse. A browser test lists one Deck in each game and checks both.
- [ ] A kept tile is worked out again after a card load, a price load, a rules change and a new day.
- [ ] An unreadable store answers 503, never an empty list.
- [ ] Nothing counts or ranks cards, Legends or Decks by popularity.
- [ ] The header's game switch goes between the two Discovers, and only while Riftbound is on.

**Tests:** new `test_riftbound_discovery.py` and `riftbound-discover.spec.ts`, plus `discover-page.spec.ts`.

### 7. Buy and Copy to my Decks

- [ ] Buy gives the lists the owner's own Buy gives for the whole Deck List, the Foil list included, signed out, with pictures on or off. The text file downloads through the gateway.
- [ ] Copy to my Decks opens the import review with every line matched in its published finish, and asks a signed-out visitor to sign in first.
- [ ] A Deck republished during the review answers 409. With publishing off, the copy answers 404.
- [ ] The import of pasted text is unchanged in both games.

**Tests:** `test_riftbound_mass_entry.py`, `test_riftbound_decklist.py`, and a browser test for each action.

### 8. Search engines

Build this only if question 2 is answered yes.

- [ ] Listed Riftbound Decks answer `index, follow`. Unlisted ones never do.
- [ ] `/riftbound/sitemap.xml` lists only Listed Riftbound Decks, and `robots.txt` names it only while Riftbound is on. Pokémon's `/sitemap.xml` is byte-identical.
- [ ] With Riftbound off, neither address names Riftbound.

`robots.txt` is Pokémon's answer today, so this slice would change one Pokémon public file.

## Proposed documentation changes

- **A new ADR**, "Riftbound publishes to its own public folder", written in slice 2. It would record the separate folder and addresses, the one card file in place of a record store, the rebuild from the database, what a restore does to revoked links, and the switch.
- **An amendment to ADR 0020** in slice 4: Riftbound's pictures are also linked for signed-out visitors, by public reference.
- **`docs/public-projections.md`** gains a Riftbound section. `docs/planning/riftbound-backend/public-routing.md` says "There are no Riftbound public routes", which slice 4 makes untrue.
- **`CONTEXT.md`** needs one line under Published Deck: each game lists its own Decks in its own Discover.

Nothing here conflicts with an accepted ADR.

## What I could not verify

- **How Riot would read its own policy.** I quote the pages. I can't say whether Riot would approve PrizeCheck, how long an answer takes, or whether its API holds every card and picture. I didn't open the developer portal's signed-in pages.
- **TCGplayer's permission** to link its pictures from a public page. I tested that two addresses load, not that they are allowed or will keep working.
- **The size of `cards.json` and the speed of Discover.** Both are estimates until slices 2 and 6 measure them.
- **The dev host's current state.** I read the repository's host files, not the host.
- **No tests were run.** This plan changes no code.
