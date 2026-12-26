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

1. **Riot's policy asks for more than a notice.** It asks a Riftbound app for a written licence or an approved API key, and it allows only card pictures that come from Riot's own API. Prizecheck has neither today. See [Riot's policy](#riots-policy).
2. **Nothing in this plan reaches the public internet by itself.** The dev site is reachable only on the owner's Tailscale network ([deployment-dev.md](../../deployment-dev.md)). The deploy script refuses Riftbound on production until [#967](https://github.com/ry-cen/prizecheck/issues/967). "Signed out" on dev means a signed-out browser on that network.

Out of scope: one social identity ([#961](https://github.com/ry-cen/prizecheck/issues/961)), Friends ([#962](https://github.com/ry-cen/prizecheck/issues/962)), the production launch (#967), and any change to what Pokémon publishes.

Already decided by the owner:

- Riftbound matches Pokémon as closely as possible.
- Standard is Riftbound's only Format, and publishing needs a `legal` result in it ([ADR 0011](../../adr/0011-publishing-needs-a-legal-target-format.md), [ADR 0029](../../adr/0029-riftbound-standard-is-its-own.md)).
- Riftbound's pictures are TCGplayer's, linked and never copied ([ADR 0020](../../adr/0020-card-art-store.md), amendment of 2026-12-21).

## Riot's policy

This section reports what the pages say. It isn't legal advice.

| Page | Date on the page |
| --- | --- |
| [Riftbound, Digital Tools Policy](https://developer.riotgames.com/docs/riftbound) | None shown |
| [Legal Jibber Jabber](https://www.riotgames.com/en/legal), Riot's fan-content policy | "Last Updated: August 2018" |
| [Developer portal general policies](https://developer.riotgames.com/policies/general) | "LAST UPDATED: MAY 29, 2025" |

### The notice

The Riftbound page says: "Your App must include the statement specified in Section 6 of Riot's Legal Jibber Jabber in a place that's clear and easy to find." Section 6 says to "conspicuously include the following notice (e.g., on your Project's website)":

> [The title of your Project] was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.

So the notice reads:

> PrizeCheck was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.

- It appears at the bottom of every Published Riftbound Deck and of Riftbound's Discover, as text, signed in or out.
- It uses no Riot logo.
- It never says that Riot approved anything. The same page says: "You can't state or imply that you or your App are endorsed or sponsored by Riot".
- **Today no Riftbound page has it.** A search of `web/src` finds "Not endorsed" on two Pokémon pages only. The policy asks this of the whole app, so slice 5 also adds the notice to the Riftbound app's Settings page.

### What the policy limits

| What Riot says | What Prizecheck does today | Effect on this plan |
| --- | --- | --- |
| "you'll need either a written license from us or a valid App-specific API key" | It has neither | [Question 1](#1-riots-permission) |
| "Your App may only use Riftbound assets (including cards) provided by the Riot API. No external or unofficial materials." | Cards come from TCGCSV. Pictures come from TCGplayer | Question 1. A public page would show these to more people |
| "You may not use our trademarks or names related to our IP as keywords or internet search tags." | Riftbound pages sit behind sign-in | [Question 2](#2-search-engines) |
| "No publishing or retaining metagame-defining data", such as "play rates for certain decks or cards" | None | Discover must never count or rank cards, Legends or Decks by popularity |
| "you may not modify or alter that format", custom ban lists included | Standard follows Riot's own rules and bans | None, while the rules file is kept up to date |
| Cards not yet in an official format may be shown "as long as you clearly label them as previewed and unreleased" | Unreleased cards carry no label | A Deck that holds one isn't legal, so it can't be published |
| "strictly for noncommercial" use, and no Project "that involves a business or legal entity" | No ads, no payments | None today |

In favour of the plan, the Riftbound page lists "Deckbuilders" and "Card libraries" as approved uses. It also says that deck managers are "generally encouraged because we want players to be able to theorycraft, deckbuild, and share their latest brews". Riot can still refuse or withdraw permission: "We may grant, deny, or even revoke API keys at our sole discretion."

The limits on keys and pictures already apply to the Riftbound pages on dev. Publishing doesn't create them. It raises what is at stake, because strangers can open the pages once Riftbound is on production.

## How Pokémon does it

| Part | How it works | Riftbound |
| --- | --- | --- |
| Command | `core/publications/publish.py` `mutate` writes a row and a sanitized snapshot to a private outbox, then replaces the public file. A failed file write is retried before the next command | Shared |
| Gate | `require_legal` works out the result inside the command's transaction and refuses anything but `legal` with `409 TARGET_FORMAT_NOT_LEGAL` | Same rule, Riftbound's own check |
| Snapshot | The Deck List's lines, never its Holdings (`publications.py` `snapshot`) | Same, with Riftbound's fields |
| Public store | `current.json`, one file in `PUBLIC_PROJECTION_DIR`. Public reads open it and never PostgreSQL | Same code, its own folder |
| Card facts and prices for public pages | A second store of records, kept up to date through a database outbox | One small file. See [The public card file](#the-public-card-file) |
| Discover | Lists Listed Decks that are legal today, newest first, 30 to a page. Since [#1067](https://github.com/ry-cen/prizecheck/pull/1067) each API process keeps worked-out tiles until the Deck, the records, the rules or the day's rule window change | Same rules and answer |
| Gateway | `/api/public/` is an anonymous `GET`: no session lookup, no identity forwarded, 120 reads a minute per address, and 600 for pictures | Same rule, under `/api/riftbound/public/` |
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
| Publishing is off (the [switch](#the-off-switch)) | "Unavailable" for every Riftbound link, and an empty Discover | Revoke and Make Unlisted still work. Publish is hidden |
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

**Search engines and the sitemap.** Pokémon's Listed Decks are indexed and appear in `/sitemap.xml`, which Pokémon's API writes. This plan starts Riftbound with neither: every Riftbound public answer says `noindex, nofollow`, Listed or not, and no sitemap names one. Riot's rule on search tags is the reason. [Question 2](#2-search-engines) asks whether to change that later.

**Sharing.** **Share** copies the page's address. No link preview is written into the page, as in Pokémon, because every page is one static file. A shared link previews as "Riftbound · PrizeCheck", with no Deck name or picture.

### Invite Links

An Invite Link belongs to a collector, not to a Deck or a game. It lets someone send a Friend Request (`CONTEXT.md`). It is `/invite/<token>`, and only Pokémon's backend answers it.

- Publishing neither creates nor reads one. A Published Deck's link is a separate token and can't be used as an invite.
- The Riftbound app serves no Friends routes, so no Riftbound Invite Link exists. An `/invite/<token>` address always resolves to Pokémon's records.
- [#961](https://github.com/ry-cen/prizecheck/issues/961) will make Friends shared by both games. An Invite Link then still needs no game in its address. This plan adds nothing that #961 would have to undo: a publication stores the account id only, never a Handle or a Display Name.

## Privacy

### What the public page exposes

This is the whole list. The answer model names each field, and anything else is refused when the snapshot is written.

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
| `cards[].finish` | Normal, Foil or Metal | Catalog |
| `cards[].card_types`, `domains` | For grouping | Catalog |
| `cards[].quantity`, `position` | The Deck List's count and order | Deck List |
| `cards[].edition_ref`, `printing_ref` | Random public references of the card, the same for every collector | Catalog (`public_ref`) |
| `cards[].image_url`, `large_image_url` | Picture addresses, added when read and never stored | [Pictures](#card-pictures-while-signed-out) |

The other public answers add only these:

| Answer | Adds |
| --- | --- |
| Standard result | `status`, `issues[]` (with the affected `edition_ref`s), `notes`, `evaluated_on`, `disclaimer` |
| Cost | The total, how many copies are priced, and one amount per `edition_ref`. No price time |
| Discover | Per Deck: the link, title, total, date, Legend's name and picture, and cost |
| Buy | TCGplayer's link and text list, which hold TCGplayer product ids |

**What the collector gives away by publishing:** the Deck List with its order, the title, and the time of the last publish. The dialog already says that anyone with the link can view it.

### What stops private data getting out

| Private data | What stops it |
| --- | --- |
| Locations and Holdings | The snapshot query reads `deck_list_line` and Catalog tables only. It joins no `holding`, and reads `location` only to check that the collector owns the Deck. The same Deck List gives the same cards whether the collector owns all of them or none |
| The private Deck name | Never read into the snapshot. The title is typed |
| Handle, Display Name, email, account id | No field for them. `deck_publication.owner_id` stays in the database |
| Deck id, Edition ids, Printing ids | Replaced by public references. The Standard check's `issues[].lines` hold Edition UUIDs in the private answer, and the public answer maps them to `edition_ref` |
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

- The setting is `RIFTBOUND_PUBLIC_DIR`, passed to the shared code as an argument. Riftbound's code never reads `PUBLIC_PROJECTION_DIR`, so a missing setting is an error and not Pokémon's folder.
- **The folder can always be rebuilt from the database.** `publication_command` keeps every stored snapshot, and `deck_publication` says which are revoked. `scripts/riftbound_public_store.py rebuild` writes both files again. The nightly Riftbound database backup therefore covers publishing, with no new archive. The same command creates the folder's files on a new host.
- Rebuild raises the store's revision above any it used before, so no old Discover cursor can match.

**Rejected: serve public pages from Riftbound's PostgreSQL.** It would avoid the host change. But then every anonymous request would reach the database that holds Holdings and Locations, and one wrong query could expose them. [public-projections.md](../../public-projections.md) rules this out for Pokémon.

**Rejected: Pokémon's folder.** Riftbound's container would gain write access to Pokémon's published Decks. The dev host also swaps that folder when it loads a staging copy.

### The public card file

The Standard result, prices and pictures on a public page must follow today's cards, not the day of publishing. Pokémon keeps one record per card in a shared store, fed by a database outbox. Riftbound has about 1,713 Printings and 2,322 Editions, so one file is enough. I estimate it below 1 MB.

```json
{"format": 1, "generation": "<sha-256 of the rest>", "enabled": true,
 "cards": {"<identity_key>": {"name": "", "card_types": [], "domains": [], "tags": [], "unique": false,
                              "printings": [["<set id>", "<number or null>"]]}},
 "printings": {"<printing_ref>": {"card": "<identity_key>", "held": false, "product_id": "652772"}},
 "editions": {"<edition_ref>": {"printing_ref": "", "finish": "normal", "amount": "0.07"}}}
```

- It holds Catalog facts and prices only. Every collector can already read them in the app.
- `product_id` is null for a picture that is off or missing, and the public answers never return it as a field.
- The daily load writes the file after its price step, in one replacement. If the write fails, the old file stays and the job exits with a new code, 6: the cards and prices loaded, and the public file was not written. If the price step failed too, the job exits 5 and names both.
- `scripts/riftbound_pictures.py` and `scripts/riftbound_prices.py` write the file too. Without that, turning pictures off would leave them on public pages.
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

- From the next request, every public Riftbound page and API answers "not found", Discover is empty, and Publish, Republish and List answer `409 PUBLISHING_OFF`. No restart is needed.
- Revoke and Make Unlisted keep working.
- Turning it on again brings back every link. Nothing is deleted.
- If the file can't be written, the script says so and exits with an error, because public pages are then still on. The fallback is to turn Riftbound off on the host.

## Card pictures while signed out

**Today they don't work signed out.** A Riftbound picture's address is `/api/riftbound/art/<printing id>/<size>`. The gateway needs a session for it. It also contains the Printing's internal id. Behind it, the API answers a redirect to TCGplayer's own server.

**The change** is a public address with the public reference: `GET /api/riftbound/public/art/<printing_ref>/<size>`. It reads `cards.json`, answers the same redirect, and works with no session. The gateway passes on only a redirect of TCGplayer's exact picture shape (`ART_LINK`), as it does today.

- **Does it work?** Yes for a sample. On 2026-12-26 I fetched `product/652772` in both sizes with no cookie and no referrer, and TCGplayer answered 200 to both.
- **What it costs.** Our server sends one small redirect per picture and stores nothing. TCGplayer's server sends the picture: 15 KB for the small one I fetched and 48 KB for the large. A page with 30 different cards is therefore about 30 redirects from us and 0.5 MB from TCGplayer.
- **Limits.** Pictures use the gateway's 600 a minute per address. A Discover page asks for 30 and a Deck page for about 30.
- **A product with no picture** shows "Artwork unavailable", as in the app.
- **The risk.** TCGplayer could block or change these addresses at any time. Riot's policy also allows only pictures from its own API. If Riot grants a key, pictures should move to Riot's source, and only this route and the job would change.

A redirect was chosen over putting TCGplayer's address straight into the answer, because the picture switch then works for pages that are already open.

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

- Treat a Riftbound path as public when the path its backend will read starts with `/api/public/`: no session, no identity, `GET` only, and the same two limiters.
- Pass on the picture redirect for the public Riftbound picture path.
- Add the public `.txt` file to Riftbound's allowed downloads.

Pokémon's branch keeps its behaviour. No new setting is needed.

**Web server.** `deploy/docker/nginx.conf` serves Riftbound's page at `/riftbound` alone. It gains `/riftbound/discover` and `/riftbound/published/<token>`, behind the same "is Riftbound on" check. `scripts/release_runtime.py` and `web/vite-riftbound-plugin.ts` copy that rule and change with it. This file ships inside the web image, so it isn't a host change.

## Host changes

Slice 2 needs these on the dev host, and the owner has to install them. No other slice needs any.

| File or folder | Change |
| --- | --- |
| `compose.riftbound.yml` | Mount `riftbound-public` in `riftbound-api` and `riftbound-tools`, and set `RIFTBOUND_PUBLIC_DIR` |
| `deploy/host/prizecheck-deploy.sh` | Create the folder with the API's owner and mode 700. Accept exactly this mount and setting: today `riftbound_model_problem` refuses every mount on a Riftbound service, and the general mount check refuses unknown folders. Run `rebuild` when the files are missing, and after a Riftbound database restore |
| `<data dir>/riftbound-public` | New folder |

- The old deploy script refuses the new Compose file, so both must be installed together, before the first deploy of slice 2.
- No new secret, port, timer or firewall rule is needed, and `riftbound-api` still gets no internet access.
- Production is untouched. It never loads the Riftbound Compose file.

## Which code is shared

| Code | Today | Change |
| --- | --- | --- |
| `core/publications/publish.py` | Opens Pokémon's database (`from app.db import connect`) and picks the store itself | Takes `connect` and the store as arguments. Pokémon passes today's |
| `core/publications/public_projection.py` | Reads `PUBLIC_PROJECTION_DIR` | Takes the folder as an argument. Pokémon passes today's setting |
| `core/publications/discovery.py` | Signs cursors with `INTERNAL_AUTH_SECRET`, and requires a Format | Takes the key and the store as arguments |
| The eight private routes in `games/pokemon/publications/publications.py` | Pokémon's file | Riftbound writes its own thin routes over the shared `mutate`. Pokémon's stay |
| `public_deck.py`: path checks, version checks, the second read before an answer | Pokémon's file | The parts that name no Pokémon model move to core |
| `PublishDialog.tsx`, `RevokeControl.tsx`, `OwnerBar.tsx` | Pokémon's client is imported directly | Move to shared web code and take the game's client |
| `PublishedDeckPage.tsx`, `DiscoverPage.tsx` | Pokémon's groups, exports and formats throughout | Riftbound gets its own pages, built from the shared `PublicLayout`, `CopyTile` and `CardPopup` |

Riftbound's code goes in `api/app/games/riftbound/publications/` and imports nothing from Pokémon ([ADR 0023](../../adr/0023-split-core-and-games-by-composition.md)).

**Pokémon stays the same**, and these prove it:

- the API snapshots in `api/tests/api_contract/` are byte-identical;
- the publishing, Published Deck and Discover tests pass with only imports and patch targets changed;
- stored commands still replay (`api/tests/replay_fixtures/publish.json` and `republish.json`), and an old Discover cursor still works;
- `check_python_boundaries.py` and `check_bundle_boundary.py` pass.

**One difference on purpose.** Pokémon's readers refuse a stored snapshot with a field they don't know. After a rollback, one newer Deck can therefore stop Discover for everyone ([public-projections.md](../../public-projections.md) describes it three times). Riftbound's reader ignores an unknown field and never returns it. The writer still refuses one.

**Discover's kept tiles.** Riftbound follows #1067. Each process keeps a Deck's worked-out tile under the token, version, content digest, `cards.json` generation, rules and code digests, and today's date. Each request reads the Listed Decks first, so an unlisted or revoked Deck is gone from the next answer.

## How this fits the neighbouring tickets

- **[#1040](https://github.com/ry-cen/prizecheck/issues/1040), deleting a Deck.** Deleting a Deck runs one shared function (`core/decks/deck_deletion.py`), and today the published copy stays public in both games. #1040 changes that for every game that can publish. **Build #1040 after slice 1 and before slice 5**, so it is written once against the shared code and no Riftbound Deck is ever left public by a delete. If slice 5 goes first, Riftbound behaves as Pokémon does today, and #1040 must also cover Riftbound's leftover Decks.
- **[#1041](https://github.com/ry-cen/prizecheck/issues/1041), suspended collectors.** Suspensions are made in Pokémon's database. Riftbound's database has its own unused copy of the column, and its API can't read Pokémon's. So #1041 can hide Pokémon's Decks but can't reach Riftbound's until #961 shares suspensions. Until then the only controls for one collector's Riftbound Decks are the switch for all of them, or turning Riftbound off. See [question 3](#3-suspended-collectors).
- **[#961](https://github.com/ry-cen/prizecheck/issues/961), one social identity.** Publications are keyed by the account id, which is already the same in both games. No Handle is stored, so #961 has nothing to migrate here.
- **[#967](https://github.com/ry-cen/prizecheck/issues/967), production.** Before launch it needs an answer to question 1 and to question 3, and the host changes above repeated for production.

## Build slices

Each slice is one pull request to `dev` with an independent review. None is filed.

| Slice | Needs | Database | Host | Turn it off |
| --- | --- | --- | --- | --- |
| 1. Share the publishing code | Nothing | | | Revert |
| 2. Public folder, card file and switch | 1 | `013` | Yes | It shows nothing |
| 3. Publish API | 2 | | | Switch |
| 4. Public API, gateway and pictures | 3 | | | Switch |
| 5. Publish dialog, public page and notice | 4, and #1040 first | | | Switch |
| 6. Discover | 5 | | | Switch |
| 7. Buy and Copy to my Decks | 5 | | | Switch |
| 8. Search engines, only if approved | 6, question 2 | | | Revert |

Slices 6 and 7 can be built side by side. The switch stays off on dev until slice 5 is deployed and the owner turns it on.

**Rolling the app back** needs no database step at any slice. The previous release ignores the table, the folder and the files. Going back past slice 4 takes the public pages away, and the same links work after the return.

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
- [ ] Turning pictures or prices off changes the file at once. A failed write exits with an error and leaves the old file whole.
- [ ] Two writers at once leave the newer data.
- [ ] A failed write in the daily job keeps the new cards and prices, exits 6, and is tried again on the next run, even when the source has published nothing new.
- [ ] `rebuild` on an empty folder restores every active publication with its visibility, and no revoked one.
- [ ] The file holds no account id, Deck, Location or internal UUID.
- [ ] The deploy script accepts exactly the new mount and still refuses any other mount, Pokémon's folder and Pokémon's keys. With Riftbound off, a deploy is unchanged.
- [ ] The dev runbook covers the install order, the switch, `rebuild` and exit code 6.

**Tests:** `test_riftbound_catalog_job.py`, `test_riftbound_migrate.py`, a new `test_riftbound_public_cards.py`, and the tooling tests for Compose and the deploy script.

### 3. Publish API

The eight private routes and their generated client. No screen changes.

- [ ] Publish, republish, list, unlist and revoke work, each repeated with the same key without a second effect.
- [ ] A not legal and an unknown Deck are refused with the result, and nothing is written. Unlist and revoke still work for them.
- [ ] A Deck List edit or a card load during a publish can't make the check and the snapshot disagree.
- [ ] A failed file write answers 503, and the next command completes it. A revoke is never undone by an older publish.
- [ ] Another collector's Deck or token answers as a missing one does.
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
- [ ] Any method but `GET` is refused with 405. Reads over the limit answer 429.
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
- [ ] The notice shows the exact text above, signed in and out, and on Riftbound's Settings page.
- [ ] Republish, Make Unlisted, List and Revoke work from the dialog and from the owner bar. A visitor sees no owner bar.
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

`GET /api/riftbound/public/discovery` and `/riftbound/discover`.

- [ ] Only Listed Decks that are legal today appear, newest first, 30 to a page.
- [ ] A Deck that is unlisted, revoked or no longer legal is gone from the next answer, on every API process. It comes back when it is legal again.
- [ ] Search finds a title and a card name. A cursor from an older list answers 409, and the page starts again.
- [ ] A Pokémon cursor is refused here, and a Riftbound one there.
- [ ] No Riftbound Deck appears in Pokémon's Discover or `/sitemap.xml`, and the reverse. A browser test lists one Deck in each game and checks both.
- [ ] A kept tile is worked out again after a card load, a price load, a rules change and a new day.
- [ ] An unreadable store answers 503, never an empty list.
- [ ] Nothing counts or ranks cards, Legends or Decks by popularity.
- [ ] The header's game switch goes between the two Discovers, and only while Riftbound is on.

**Tests:** new `test_riftbound_discovery.py` and `riftbound-discover.spec.ts`, plus `discover-page.spec.ts`.

### 7. Buy and Copy to my Decks

- [ ] Buy gives the lists the owner's own Buy gives for the whole Deck List, the Foil list included, signed out. The text file downloads through the gateway.
- [ ] Copy to my Decks opens the import review with every line matched, and asks a signed-out visitor to sign in first.
- [ ] A Deck republished during the review answers 409.
- [ ] The import of pasted text is unchanged in both games.

**Tests:** `test_riftbound_mass_entry.py`, `test_riftbound_decklist.py`, and a browser test for each action.

### 8. Search engines

Build this only if question 2 is answered yes.

- [ ] Listed Riftbound Decks answer `index, follow`. Unlisted ones never do.
- [ ] `/riftbound/sitemap.xml` lists only Listed Riftbound Decks, and `robots.txt` names it only while Riftbound is on. Pokémon's `/sitemap.xml` is byte-identical.
- [ ] With Riftbound off, neither address names Riftbound.

`robots.txt` is Pokémon's answer today, so this slice would change one Pokémon public file.

## Proposed documentation changes

- **A new ADR**, "Riftbound publishes to its own public folder", written in slice 2. It would record the separate folder and addresses, the one card file in place of a record store, the rebuild from the database, and the switch.
- **An amendment to ADR 0020** in slice 4: Riftbound's pictures are also linked for signed-out visitors, by public reference.
- **`docs/public-projections.md`** gains a Riftbound section. `docs/planning/riftbound-backend/public-routing.md` says "There are no Riftbound public routes", which slice 4 makes untrue.
- **`CONTEXT.md`** needs one line under Published Deck: each game lists its own Decks in its own Discover.

Nothing here conflicts with an accepted ADR.

## What needs approval

If you approve the plan, you approve these:

1. **Database:** one Riftbound table, `riftbound_publishing_setting`. No change to Pokémon's database.
2. **API:** eight new private routes, seven new public addresses, and two new fields on the Riftbound import review. No Pokémon route changes.
3. **Gateway:** Riftbound's public paths need no sign-in.
4. **Dev host:** the folder, the Compose file and the deploy script in [Host changes](#host-changes), installed by you.
5. **Order:** #1040 is built before slice 5.

## Questions for Raian

### 1. Riot's permission

Riot asks for a licence or an approved API key, and for pictures from its own API. When should we ask?

**Recommendation:** build slices 1 to 7 for dev only, and apply for the key as soon as slice 5 can be shown. Don't turn Riftbound on in production before Riot answers.

| Answer | What changes |
| --- | --- |
| Build now, apply once it can be shown (recommended) | Nothing in the slices. #967 gains "Riot has approved a key" as a condition. If Riot requires its own card data or pictures, that is a new ticket |
| Ask Riot first, build later | Work stops after slice 1. The application can use a mock-up, which Riot accepts |
| Launch without a key | Nothing in the slices. You accept that the site doesn't meet Riot's written terms and that Riot can tell you to take it down |

Only you can apply, because the form asks for your name and contact details.

### 2. Search engines

Should Google be able to list Riftbound Decks, as it can list Pokémon's?

**Recommendation:** no, until Riot has answered. Riot says not to use its names "as keywords or internet search tags". I can't tell whether an ordinary page title counts.

| Answer | What changes |
| --- | --- |
| Not yet (recommended) | Listed Decks appear in Discover only. Slice 8 waits |
| Yes, as in Pokémon | Slice 8 is built after slice 6 |

### 3. Suspended collectors

If you suspend someone for abuse, #1041 can hide their Pokémon Decks but not their Riftbound ones until #961 is done. Is that acceptable on production?

**Recommendation:** no. Accept it on dev, where only people on your network can reach the site, and finish #961 and #1041 for Riftbound before production.

| Answer | What changes |
| --- | --- |
| Wait for #961 before production (recommended) | #967 gains #961 and #1041 as conditions for publishing. The switch can stay off if Riftbound itself launches sooner |
| Launch sooner | An extra small slice: a script that lets you hide one collector's Riftbound Decks by hand |

## What I could not verify

- **How Riot would read its own policy.** I quote the pages. I can't say whether Riot would approve Prizecheck, or whether its API holds every card and picture. I didn't open the developer portal's signed-in pages.
- **TCGplayer's permission** to link its pictures from a public page. I tested that two addresses load, not that they are allowed or will keep working.
- **The size of `cards.json` and the speed of Discover.** Both are estimates until slices 2 and 6 measure them.
- **The dev host's current state.** I read the repository's host files, not the host.
- **No tests were run.** This plan changes no code.
