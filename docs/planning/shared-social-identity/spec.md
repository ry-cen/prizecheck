# One social identity for Pokémon and Riftbound

**Status:** proposed. Waiting for the owner's approval and the [four questions](#questions-for-raian). Nothing is built, and no ticket is filed.

**Tracking:** [#961](https://github.com/ry-cen/prizecheck/issues/961), part of [#683](https://github.com/ry-cen/prizecheck/issues/683). Related: [#531](https://github.com/ry-cen/prizecheck/issues/531) and [#533](https://github.com/ry-cen/prizecheck/issues/533).

**Read against:** `dev` at `da67be11`. The one commit since then, `f7b6e957`, touches none of the code this plan cites. The draft decision record is [ADR 0031](../../adr/0031-one-social-identity-kept-in-pokemons-database.md).

## What we are building

- A collector has one Handle, one Display Name, one Invite Link and one set of Friends in both games.
- A Block or a Suspension applies in both games at once.
- Riftbound shows the same Privacy settings and the same Friends list as Pokémon.
- The random Handles in Riftbound's database go away. No Pokémon Handle or friendship changes.

The owner decided the first two points on 2026-12-22. This spec decides where the data is stored, how Riftbound reads it, and in which order to build it.

Out of scope: Friends' Riftbound Collections and Hidden Locations ([#962](https://github.com/ry-cen/prizecheck/issues/962)), Loans ([#963](https://github.com/ry-cen/prizecheck/issues/963)), Trades and Near You ([#964](https://github.com/ry-cen/prizecheck/issues/964)), publishing ([#960](https://github.com/ry-cen/prizecheck/issues/960)), and account deletion, which doesn't exist yet. [What the later tickets need](#what-the-later-tickets-need) shows that this design carries them.

## The design in short

1. **Pokémon's database keeps the only copy** of names, Friends, Friend Requests, Blocks, Suspensions and Reports. Pokémon's API stays the only program that changes them.
2. **Riftbound's screens call Pokémon's existing routes.** They are on the same address with the same sign-in, so this needs no new API.
3. **Riftbound's service asks Pokémon's API** when it needs to know who someone's Friends are, before it shows or lends any cards. The gateway gives it a short-lived pass for that one collector.
4. **No answer means no.** Riftbound never guesses, never uses an older answer and never keeps a copy of who is Friends with whom. The one thing it will store, from #963 on, is the record of each Loan and Trade: the two account ids, their names and a random reference. [#1041](#1041-suspended-collectors-published-decks) adds a random reference for each publisher.

## What exists today

| Part | Pokémon | Riftbound |
| --- | --- | --- |
| Accounts and sessions | `"user"` and `session`, read by the gateway | The same ones. The gateway signs the account id for Riftbound's service |
| Handle, Display Name | `collector_profile` (`migrations/100_collector_profile.sql:8`) | The same table, with a random Handle and the name "Collector". Nothing reads it |
| Invite Link, held Handles | `invite_link`, `released_handle` | Empty tables |
| Friends, Friend Requests, declines | `friendship`, `friend_request_declined` | Empty tables |
| Blocks | `block` | Empty table |
| Suspension | `collector_profile.suspended_at` | Unused column |
| Open discovery | `discovery_setting` | Empty table |
| Reports, moderation | `trade_report` and its two snapshot tables, `moderation_event` | Empty tables |
| Friend Request notice | None stored. The Friends badge counts pending requests (`web/src/social/FriendsDrawer.tsx`) | None |
| Loan and Trade notices | `inbox_update`. Each row must name a Loan or a Trade | Empty table |
| Loans, Trades, promises | `loan`, `trade`, `reserved_copies` | Empty tables, but the promise check runs on every Holding change |

Facts from the code that shape the design:

- **One transaction does a lot.** Remove Friend and Block (`api/app/core/social/friends.py:187`, `:606`) and Suspension (`api/app/core/social/reports.py:449`) also cancel open Loans and Trades, release promised copies and write notices, all together. Moving names or Blocks out of Pokémon's database would split that.
- **13 Pokémon modules read these tables.** Only `social/friend_copies.py` reads them in the same statement as another collector's cards.
- **Riftbound's page can already reach these routes.** The gateway sends every `/api/` path outside `/api/riftbound` to Pokémon (`auth/src/server.ts:776`).
- **The Friends drawer, Privacy section and Blocked list are shared web code** already. Neither game's code is imported by them.
- **Riftbound needs Pokémon's database to sign anyone in**, because sessions are there. So Riftbound doesn't work today when that database is down.
- **Published Decks ignore Suspension** in both games. [#1041](https://github.com/ry-cen/prizecheck/issues/1041) covers that.

## Where each thing lives

| Data | Home | How Pokémon reads it | How Riftbound reads it |
| --- | --- | --- | --- |
| Handle, Display Name, Invite Link | Pokémon's database | As today | The page calls `/api/profile`. Its service gets account ids, and with #963 the Display Name of someone in a Loan |
| Friends, Friend Requests | Pokémon's database | As today | The page calls `/api/social/...`. Its service asks |
| Blocks | Pokémon's database | As today | The page calls `/api/social/blocks`. Its service is never told of a Block, only that someone isn't in the answer |
| Suspensions, Reports, moderation | Pokémon's database | As today | From #963, a suspended collector is "not available", like a Blocked one. Reports go to Pokémon's route, with #964 |
| Open discovery, zip | Pokémon's database | As today | Its service asks who is near, with #964. It never gets a zip |
| Hourly limits for lookups and Friend commands | Pokémon's database | As today | The same limits, counted together, because the same routes count them |
| Hidden and For trade Locations | Each game's own database | As today | From its own database, in the same statement as the cards |
| Loans, Trades, promises, their notices | Each game's own database | As today | From its own database |

A new game would follow the last column.

## Options compared

| | **A. Pokémon's database, with a signed question** (recommended) | B. A sign-in database, copied to each game | C. A separate social service | D. Riftbound's role reads Pokémon's database | E. Riftbound keeps a copy of Friends and Blocks |
| --- | --- | --- | --- | --- | --- |
| **Privacy** | Riftbound learns the Friends of a collector whose request it is handling | Every game holds every Handle | As A | The database can't tell who is asking, so Riftbound could read everyone's Friends | Riftbound holds everyone's Friends and Blocks |
| **When it fails** | Riftbound's social screens stop. Nothing is shown | Games work from a copy that may be old | Social stops in **both** games | Riftbound's social screens stop | Works from a copy that may be old, so a Block can be ignored |
| **Speed** | One extra local request for each Riftbound social request | Local reads | One extra request in both games | Local reads | Local reads |
| **Migration risk** | Pokémon's data doesn't move | Live Handles move, and the sign-up transaction splits | Live Friends and Blocks move, and Block's transaction splits | Pokémon's data doesn't move | Needs an ordered feed and a repair process |
| **Backups** | One dump holds the identity, as today | A third database that must match both games | A third database that must match both games | As today | Two copies that can disagree after a restore |
| **Separate servers later** | Works | Works | Works | Doesn't work | Works |

**A is the recommendation.** It is the only option that neither moves Pokémon's live data nor lets Riftbound act on an old Block. Its cost is that Riftbound's social screens need Pokémon's API to be up.

B is close to what [identity-migration-decisions.md](../shared-core/identity-migration-decisions.md) proposed for Handles in 2026-11, when Friends and Blocks were to stay separate in each game. That is no longer the plan.

## The signed question

This is how Riftbound's service learns who someone's Friends are.

```text
browser ── /api/riftbound/friends ──> gateway ── signed id + pass ──> Riftbound's service
                                                                          │ id + pass
                                                                          v
                                                       Pokémon's API: /internal/social/v1/friends
```

**The pass.** For a listed set of Riftbound social paths, the gateway adds one header, `x-internal-social`. Its value is the time and an HMAC-SHA256 over these lines:

```text
social
v1
riftbound
<purpose, "friends" at first>
<account id>
<time in seconds>
```

- **The key** is derived from `INTERNAL_AUTH_SECRET` with a fixed label. The key is `HMAC-SHA256(INTERNAL_AUTH_SECRET, "prizecheck social pass v1")`, used as raw bytes. The same secret already makes other values: the request signature, the price budget signature, the keys for price callers and for native sign-in, and the page cursors of Discover, Pokémon's Catalog, Collection and Decks. None of them ever signs that label. The messages start with an HTTP method, `budget`, `price-caller`, `native-approve-key`, or the opening bracket of a cursor's JSON. So none can be used as a pass or reveal its key. Nothing new may sign a message that a caller could make equal to the label. The gateway, Pokémon's API and Pokémon's own tools hold the secret today, and no new one is created. Riftbound receives passes and can't make one. The deploy script already refuses a secret shorter than 32 characters. The gateway must check the same at startup while Riftbound is on, because Riftbound will now hold values made with it.
- **It names one collector, one game and one purpose**, and works for 10 seconds. The signed account id works for 30, but Riftbound asks at once and waits two seconds at most. A pass can be used more than once in that time. That is acceptable for `friends`, which only reads. Any later question that stores something must give the same result when it is repeated.
- **No other Riftbound request carries one.** Opening the Catalog gives Riftbound's service nothing to ask with.
- **It travels in headers only**, with the account id, never in the address. Pokémon's API checks its form as strictly as Riftbound's service checks its signed id (`api/app/games/riftbound/identity.py:44`), before it does any arithmetic on it.
- **The browser never sees it.** The gateway builds its headers from nothing, and nginx clears a copy sent from outside.

**The question.** `GET /internal/social/v1/friends`, with the account id and the pass. The path is outside `/api/` on purpose. The gateway passes on every signed-in `/api/` path, `/api/internal/` included, but answers 404 for this one. nginx never sends it on, and answers with the site's normal page. The gateway does follow a redirect from Pokémon's API, but it adds no pass to that request, so this route would refuse it. A later route without a pass must also refuse any request that carries the gateway's signature.

**The answer.** `{"viewer": "<account id>", "friends": ["<account id>", ...]}`

- It lists accepted Friends with no Block either way, from `friends_of`, the function Pokémon uses.
- It holds no names. The page already has its Friends' names from `/api/social/friends`.
- Someone who is missing is just missing. This answer can't tell a Block from an ended friendship.
- The pass is checked before the switch, so nobody without one can tell whether the switch is on. A wrong, old or foreign pass gets 401. An account with no profile gets an empty list.

**Riftbound's side.**

- It asks before it opens its own database transaction, so it holds no lock while it waits.
- It allows one second to connect and two seconds in total. It doesn't retry or follow redirects.
- It uses an answer only for the request that asked, and only until three seconds after it **sent** the question. After that it drops the request with 503.
- An error, a time-out, a different `viewer` or an answer it can't parse all raise the same error, `SOCIAL_UNAVAILABLE`, status 503.
- It writes no answer, pass or account id to a log.

**The version.** Pokémon and Riftbound can run different releases, because each goes back to its own last good release. So Pokémon keeps `v1` until no release that Riftbound could return to uses it, and only adds fields to it.

**The off switch.** One row in Pokémon's database, `social_sharing_setting.enabled`, off by default. While it is off or missing, every question with a good pass answers 503, and so does any later question that needs no pass. Riftbound then moves no Loan forward and cancels none. `scripts/social_sharing.py on|off` changes it, and no restart is needed. It doesn't affect Pokémon's own screens.

## When something is down or off

| What happens | Pokémon | Riftbound |
| --- | --- | --- |
| Riftbound is off, stopped or never installed | Nothing changes. Pokémon never calls Riftbound | Not available, as today |
| Riftbound comes back after weeks | Nothing | Asks fresh questions. It has no old copy to correct |
| Pokémon's API is down, for example in a deploy | Down, as today | Catalog, Collection and Decks work. Friends and Privacy say they are temporarily unavailable. Nothing about a Friend is shown |
| Pokémon's database is down | Down, as today | Nobody can sign in, as today |
| The question is slow | Nothing | 503 after two seconds. The rest of the page works |
| Riftbound's database is down | Nothing | Friends and Privacy still work, because the page gets them from Pokémon's API. Riftbound's cards don't |
| The switch is off | Nothing | Friends and Privacy work. Anything that shows a Friend's cards answers 503 |
| Reading a Hidden Location fails | As today | The whole read fails, because the cards and the hidden rule are one statement |

**The rule behind the table.** A read that fails can only take something away. No code path turns a failed question into an empty list, "not Blocked" or "not hidden". Slice 5 tests each failure for this.

**The dev site.** Production clones on dev keep friendships but [empty the Block table](../dev-staging-clone/design.md). Riftbound's dev database is real and isn't cloned. So a Block made on dev is missing while a clone is active. Only the owner can sign in to a clone, so the exposure is small, but the clone must still set the switch to off. The clone policy lists every table, so the new one needs an entry there anyway.

## How a Block takes effect in both games

A Block, an unfriending or a Suspension is one write in Pokémon's database. It is in force when that write commits. There is no second write to fail.

**Reading a Friend's cards.** Riftbound asks for the Friends, then reads the cards of those Friends.

| Order of events | Result |
| --- | --- |
| The Block commits before the question | The Friend isn't in the answer. Nothing is shown |
| The Block commits after the question, before the page answers | This one request may still show what it would have shown a moment earlier. The limit of three seconds from sending the question bounds it. The next request shows nothing |
| The Block commits after the page has answered | The cards stay on the other person's screen until the page reads again. Pokémon is the same today |

Pokémon has the middle row too, for the length of one database statement. In Riftbound it is up to three seconds. It can't expose a Hidden Location, a promised copy or a Location name, because those come from Riftbound's own database at the time of the read.

**Changing something between two collectors.** Riftbound has no such step until #963. The hard case is a Loan that is being accepted while the other side Blocks. The two games' databases can't commit together, so the design makes the leftover harmless and removes it:

1. Riftbound asks Pokémon about the pair. Pokémon **locks both collectors, then reads** whether they may deal, then finds or makes their **pair reference**, a random id it stores for these two people. It commits before it answers. A Block, an unfriending and a Suspension take the same locks (`lock_owners`), so none of them can miss a reference that is being made.
2. Riftbound saves the Loan with that reference.
3. When a Block, an unfriending or a Suspension commits, Pokémon marks the reference as ended **in the same transaction**. A reference never comes back to life. If the two become Friends again, or a Block or Suspension is lifted, they get a new one.
4. Riftbound asks about its references before each Loan step, when it lists Loans, and once a minute for Loans nobody has handed over. An ended reference means the Loan is cancelled, by the same rule as Pokémon's today.

The lock in step 1 matters. Without it, a Block could run while the reference was still unsaved, not see it, and leave it active for good.

So a Block that lands between steps 1 and 2 leaves a Loan with an ended reference. No step can move it on, and the next check cancels it. This doesn't depend on a message being delivered, on the order of messages or on Riftbound being up at the time. Unfriending and then becoming Friends again within the minute still cancels it, because the old reference stays ended.

| A race can | A race can't |
| --- | --- |
| Show a Friend's cards for up to three seconds after a Block | Show them on any request that starts after the Block |
| Leave a Riftbound Loan "accepted", and its copies promised, until the next check | Let that Loan be handed over in a step that starts after the Block |
| Let a handover that was already being saved finish. It then stays open, as if it had been confirmed just before the Block | Lose a Block, or cancel a Loan that was handed over |

If Pokémon doesn't know a reference, for example after restoring an old backup, Riftbound pauses that Loan and doesn't cancel it. Cancelling would let one bad restore end everyone's Loans. The next step a collector takes asks about the pair again. A Loan or Trade counts as handed over once **either** side has confirmed, as in Pokémon today (`UNCONFIRMED_HANDOVER` for Loans, and the swap times in `social/trades.py:594` for Trades). From then on it needs none of these answers. The other side can still confirm, and the Loan can still be marked returned, whatever Pokémon says about the pair. If the only confirmation is taken back, the Loan needs the answers again, and an ended reference cancels it. Pokémon does this for a Suspension today.

This is an argument, not a test result. #963 must prove it with two real databases. Its tests must include a Block, an unfriending and a Suspension at each of these moments: while the reference is being made, between steps 1 and 2, and just after a check.

## Retiring Riftbound's own Handles

**What they are.** Whenever Riftbound first stores something for a collector, the trigger `onboard_collector_profile` makes a profile with `collector_` and eight random characters (`migrations/core/000_baseline.sql:1109`, `:2857`).

**Nobody has seen one.** No Riftbound route or screen reads `collector_profile`, in the service or in the web code. No foreign key outside the social tables points to it.

**Counts, from code and fixtures only:**

| Where | Count |
| --- | --- |
| Riftbound routes or screens that show or accept a Handle | 0 |
| Handles that a Riftbound migration adds itself | 0 |
| Riftbound tests that check a Handle | 0 |
| API test files that insert Riftbound owners directly, and so make Handles | 11 files, 17 inserts |
| Browser specs that insert Riftbound owners directly | 4 |
| Load-test owners (`scripts/load/riftbound.sql`) | 520 |

**The migration** goes in `migrations/riftbound/`, at the next free number. That is `013` today, but #960 plans to use `013` too, so whichever lands second takes the next one. In one transaction it:

1. stops and changes nothing if it finds any friendship, Block, decline, Invite Link, held Handle, discovery setting or waiting invite event, or any profile that isn't exactly as generated;
2. removes the trigger;
3. removes the tables `collector_profile`, `friendship`, `block`, `friend_request_declined`, `invite_link`, `invite_projection_outbox`, `released_handle` and `discovery_setting`, the view `open_discovery`, and the ten functions that only they use. `distance_band` stays, though nothing in Riftbound calls it after this. It reads no table.

**Why remove the tables and not only the rows.** An empty `block` table would tell a careless query that nobody is Blocked. A missing table is an error.

**What stays.** `inventory_owner`, and every Loan, Trade, thread and notice table. The promise check on Holdings uses the Loan and Trade tables, and #963 and #964 need them.

**Tried already.** I ran all of Riftbound's migrations and a draft of this one on a throwaway PostgreSQL 16, with no connection to any site:

- It took 5 ms with three owners, and kept them.
- A new owner, a Location and changes to a Holding worked afterwards, and the promise check still ran.
- No remaining function named anything removed.
- It refused, and kept every row, for a changed name, a chosen Handle, a Block and a friendship.

**Pokémon can't be affected.** The file is in Riftbound's track, and each game's migrator refuses the other game's database. The file must not go in the core track, because Pokémon runs that too and would lose its own Handles.

**If a live count is wanted.** Raian can run this on Riftbound's database. It changes nothing and shows no account or Handle. Retirement is safe when `profiles` equals `generated_handles`, and `changed_by_someone` and `other_social_rows` are both 0. The migration checks the same by itself, so this is optional.

```sql
BEGIN READ ONLY;
SELECT count(*) AS profiles,
  count(*) FILTER (WHERE handle ~ '^collector_[bcdfghjklmnpqrstvwxz2689]{8}$') AS generated_handles,
  count(*) FILTER (WHERE display_name <> 'Collector' OR handle_changed_at IS NOT NULL
                      OR suspended_at IS NOT NULL OR open_to_cash_offers) AS changed_by_someone,
  (SELECT count(*) FROM inventory_owner) AS owners,
  (SELECT count(*) FROM friendship) + (SELECT count(*) FROM block) + (SELECT count(*) FROM friend_request_declined)
    + (SELECT count(*) FROM invite_link) + (SELECT count(*) FROM invite_projection_outbox)
    + (SELECT count(*) FROM released_handle) + (SELECT count(*) FROM discovery_setting) AS other_social_rows
FROM collector_profile;
COMMIT;
```

To confirm that Pokémon's Handles and friendships didn't change, run this on Pokémon's database just before and just after the deploy. It shows counts and a fingerprint only. A collector who changes a Handle or a Friend in between changes the fingerprint too.

```sql
BEGIN READ ONLY;
SELECT count(*) AS handles, md5(string_agg(user_id || ' ' || handle, ',' ORDER BY user_id COLLATE "C")) AS digest
  FROM collector_profile;
SELECT count(*) AS friendships,
  md5(string_agg(user_low || ' ' || user_high || ' ' || state, ',' ORDER BY user_low COLLATE "C", user_high COLLATE "C")) AS digest
  FROM friendship;
COMMIT;
```

I ran both queries on the throwaway database, not on any live one.

## Access between the games

What each service holds. **Bold** is new.

| Service | Secrets | May ask or read |
| --- | --- | --- |
| Gateway | Both games' signing keys, sign-in secrets, Pokémon's database password | **Makes passes** |
| Pokémon's API | Pokémon's key and database password | **Checks passes and answers** |
| Riftbound's API | Riftbound's key and database password. No change | **Pokémon's internal question, with a pass** |
| Pokémon's tools and clone import | The same as Pokémon's API, today. No change | Nothing new |
| Riftbound's tools | Riftbound's database password. No change | Nothing new. They are on the same private network, so they can reach the internal route, but they never receive a pass |

The rules of [#786](https://github.com/ry-cen/prizecheck/issues/786) stay: Riftbound never receives `INTERNAL_AUTH_SECRET`, `BETTER_AUTH_SECRET` or a Pokémon database password, Pokémon's API never receives a Riftbound secret, and no Pokémon database lets Riftbound's role connect. Riftbound's service can already reach `http://api:8000`, because both are on the private `backend` network, so no network changes.

**What a compromised Riftbound service could reach**

| | Reach |
| --- | --- |
| Already today | Everything in Riftbound's database, and every Riftbound request that arrives. The routes of Pokémon's API and of the gateway that need no signature or session. It reaches the gateway without going through nginx |
| Already today, and **should be fixed first, whatever is decided here** | **It can act as any visitor in Pokémon.** The gateway passes on whatever content type Riftbound's service sends (`auth/src/server.ts:991`), on the site's own address, and the site sets no content security policy. A web page sent from there would run as the visitor, and could read their Friends and change them. I read this in the code and didn't try it. Slice 4 closes it |
| Added by slice 5 | The account ids of the Friends of a collector who is using a Riftbound social screen, for 10 seconds after each request |
| Added later by #963 | The Display Names of that collector and, one at a time, of their Friends. It can **work out** that a Friend is suspended: they are in `friends` but "not available". It can make Pokémon store a reference for that pair. Its database, and its backups, hold who has lent to whom, with names |
| Added later by #964 | Which Friends of that collector are suspended, by comparing two answers. The account id, trader id, name, Distance band and Open to cash offers setting of collectors near that collector. It could match a trader id to a person. If someone it knew becomes "not available", it can guess at a Block or a Suspension, and comparing several collectors' answers makes the guess better |
| Still out of reach | Handles, Invite Links, emails, sessions, zip codes, Pokémon's messages, which side made a Block, why someone is Suspended, and the Friends of anyone whose browser isn't asking for a Riftbound social path. It can't add a Friend, lift a Block or change a name |

A compromised Riftbound could also ignore the answer and show anyone's Riftbound cards, because those are in its own database. No design for shared identity prevents that.

## What the collector sees

- **Riftbound's Settings** gain **Privacy**, with the Handle, Display Name, Invite Link and Blocked Collectors sections that Pokémon has. A change in one game shows in the other the next time its page reads it.
- **Riftbound's header** gains **Friends**, with the same drawer and the same badge for new Friend Requests.
- **Collection**, the button beside a Friend, isn't shown in Riftbound until #962.
- **Remove Friend and Block** say what they cancel. In Riftbound, the Loans and Trades they list are Pokémon's, so the text must say so. See [question 3](#3-should-remove-friend-and-block-say-that-they-apply-in-both-games).
- **An Invite Link** opens the page it opens today, whichever game it was copied in.
- **Suspension** stops a collector from sending a Friend Request from either game, with the message Pokémon has.
- If Pokémon's API doesn't answer, these parts say they are temporarily unavailable, with the wording the shared components have.

## What the later tickets need

None of this is built in #961. It is here to show that the later tickets add to the design and don't replace it.

### #962, Friends' Collections and Hidden Locations

- `social.friend_copies` takes the list of Friends as an argument. Pokémon passes the result of `friends_of`, and Riftbound passes the answer to its question. The spare-copy and Hidden Location rules stay in one place.
- Hidden Locations need no shared data. The columns and the rule exist in Riftbound's database already.
- Riftbound addresses a Friend by account id, where Pokémon uses the Handle, so its service still never sees one.
- A Friend who never opened Riftbound has no cards there. The page shows an empty Collection and doesn't say why.
- [Question 2](#2-may-friends-see-your-riftbound-cards-straight-away) decides when existing Friends first see a Riftbound Collection.

### #963, Loans

- **Promises across two owners stay inside one database.** Both collectors' Riftbound cards are in Riftbound's database. So one transaction locks both owners in the order [ADR 0014](../../adr/0014-friend-reads-and-two-owner-loans.md) sets, and `reserved_copies` and its checks work there unchanged. Pokémon is asked before the transaction, never inside it.
- **A Friend may have no row in Riftbound yet.** `lock_owners` locks nothing for an unknown id (`api/app/core/social/owners.py:32`), and a Loan must name a known owner. So the step makes both owner rows first, in the same fixed order.
- **A second question, `pair`**, with the purpose `loan` in the pass, is asked when a Loan starts. Pokémon requires an accepted friendship every time, even if the pair has a reference already. It answers for **one** other collector: both Display Names and the [pair reference](#how-a-block-takes-effect-in-both-games), or "not available". A stranger, a Block, a Suspension and an unknown id all give the same "not available". One pair at a time keeps the locks short. A pass doesn't name the other collector, so Pokémon also counts these questions for each asking collector and stops at an hourly limit. That keeps Riftbound from looking people up in bulk. Making a reference is the only thing Riftbound can cause Pokémon to store. There is at most one active reference for a pair, so asking again returns the same one.
- **A third question, `references`**, takes up to 200 references and says which have ended. It needs no pass, because it runs on a timer. A reference has at least 128 random bits and names nobody, so it is its own permission. Anything on the private network can call it, and an unknown reference is answered as unknown.
- **Names on a Loan** are saved when it starts, as today. They have to be: a Loan that was handed over stays open after a Block, and its lender must still see who has the cards. The trigger that updates them is gone in Riftbound, so #963 updates the names on all of a pair's Loans whenever `pair` answers. Between those times a name can be old, including one that moderation has removed. A saved name is never used to decide what someone may do.
- **Notices** stay in each game's `inbox_update`. If one badge should cover both games, the page adds two counts.
- Before Remove Friend or Block, the page lists open Loans from both games. If one game doesn't answer, it says it couldn't check that game.

### #964, Trades and Near You

- **Who is near** is a question to Pokémon, which holds Open discovery and zips. The answer has a trader id, a Display Name, a Distance band and the account id. Riftbound's service needs the account id to find cards. Its own answers to the browser keep [ADR 0016](../../adr/0016-trading-beyond-friends-uses-one-reach-rule-and-trader-ids.md)'s rule: strangers get a trader id only.
- **One switch.** Open discovery, removal from it, and Open to cash offers stay one setting for both games, unless #964 decides otherwise.
- **Trades beyond Friends.** ADR 0016 lets two collectors deal if they are Friends, are near each other, or already have a conversation, and never across a Block or a Suspension. Friends and nearness are in Pokémon's database. Riftbound's conversations are in Riftbound's. So Trades ask `pair` with a purpose of their own, `trade`, and only this one goes beyond Friends:
  - The first time, `pair` gives a reference only if the two are Friends or near.
  - Later, if Riftbound has a conversation for the pair, it sends the pair's last reference with the question. Pokémon checks that the reference belongs to these two people. It proves an earlier contact that Pokémon allowed, even if it has ended since. Pokémon then checks only for a Block or a Suspension, and gives the active reference or a new one.
  - Only Riftbound knows whether the conversation exists. It can't claim one with a stranger, because it has no reference to show. A compromised Riftbound could claim one with a Friend or former Friend it holds a reference for.
  - A counter or an acceptance happens inside a conversation, so it needs only the check that the reference hasn't ended. Unfriending ends the reference, and that closes the open Trade if neither side has confirmed it, as it does in Pokémon. The two can still start a new one in the same conversation, with `pair` and the ended reference.
- **A Friend's Trade List** must be hidden while either side is suspended (`api/app/core/social/friend_copies.py:150`). The `friends` answer ignores Suspension, as a Collection does today, so it can't be used for this. Trade List reads need their own purpose, `trade-friends`. Its answer leaves out suspended Friends and is empty for a suspended asker.
- **Riftbound's `trade_reach`** goes in slice 1 because it reads the social tables. #964 replaces it with these answers.
- **Open to cash offers** is needed before a cash-only Trade, so the `trade` answer includes the other collector's setting.
- **Reports** go to Pokémon's route from the browser, so one queue shows both games and the Block is made there. The Riftbound Trade's details must be added without letting Riftbound write to Pokémon. One way is for Riftbound to keep its own snapshot under the Report's id. The owner's screen then reads both, which needs a decision on how Riftbound knows the owner (IM-7 in the shared-core documents).
- **Messages** belong to a Loan or a Trade, so they stay in that game. #964 decides whether one list shows both games.
- **A Trade that mixes games** would need two databases to commit together. See [question 4](#4-may-one-loan-or-trade-mix-games).

### #1041, suspended collectors' published Decks

A visitor to a published Deck isn't signed in, so there is no pass. The same idea as the pair reference works for one person: when a collector publishes, Riftbound gets a random reference for them, and asks before it shows their Decks whether it is suspended. Decks published before that need the owner to run one command that fills in references. #1041 decides the details. #960's draft asks for #961 and #1041 before Riftbound publishing reaches production, and this plan agrees.

### #1040, #934 and production

- [#1040](https://github.com/ry-cen/prizecheck/issues/1040) (deleting a Deck unpublishes it) needs nothing from this.
- [#934](https://github.com/ry-cen/prizecheck/issues/934) (Riftbound's own subdomain) must also serve `/api/profile`, `/api/social` and `/invite` there, and send them to Pokémon's API.
- Production refuses Riftbound today, so no collector there can use any of this until [#967](https://github.com/ry-cen/prizecheck/issues/967). Some of the code still ships in the next release. See [every change](#every-change-that-needs-approval).

## Every change that needs approval

| Slice | Database | API | Gateway and nginx | Sign-in and secrets | Host files | Backups |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Retire Handles | One Riftbound migration removes the trigger, 8 tables, 1 view and 10 functions | None | None | None | None | New Riftbound dumps no longer hold Handles |
| 2. Privacy in Riftbound | None | None | None | None | None | None |
| 3. Friends in Riftbound | None | None | None | None | None | None |
| 4. Safe answers from Riftbound | None | None | The gateway sends on only JSON, plain text, listed downloads and picture redirects from Riftbound | None | None | None |
| 5. The signed question | One Pokémon migration (`171` today) adds the switch table. The clone policy sets it to off | New internal `GET /internal/social/v1/friends` on Pokémon's API. New `GET /api/riftbound/friends`, which answers account ids | The pass, on listed Riftbound paths. nginx clears the new header | No new secret. A derived key. The gateway checks the secret's length at startup | `compose.riftbound.yml` gives `riftbound-api` the address `POKEMON_API_ORIGIN`. The dev host files must be installed again | The switch is in Pokémon's dump |

No slice changes a database role, a network, a backup job or an existing API route.

**What a release to production carries.** Production refuses Riftbound's services, so slice 1's migration doesn't run there and Riftbound's screens aren't reachable. But Pokémon and Riftbound share one release, so the next release after a slice carries its code too:

- slices 2 and 3: the shared web components. Pokémon's screens there look the same, because the new sentence about both games shows only where Riftbound is on;
- slice 4: the gateway's list of allowed types, which applies to Riftbound's answers only;
- slice 5: Pokémon's migration, the internal route with its switch off, the gateway's length check and nginx's new header line. With Riftbound off, the gateway makes no pass and the route answers 401 to everything.

Each still needs the owner's approval as part of a release.

**Rollback**

| Change | How to undo it |
| --- | --- |
| Riftbound migration, slice 1 | The previous Riftbound release runs on the new schema, because it never reads these tables. To bring the tables back, add a migration that repeats their definitions from the core baseline. The dump made before the deploy still has the old random Handles, and nothing needs them |
| Pokémon migration, slice 5 | Turn the switch off. The previous Pokémon release ignores the table. Remove it later with another migration, if wanted |
| Web and gateway changes | Return to the previous release. They store nothing |

**Restoring backups.** The two databases are dumped one after the other, not at one moment. That is safe here, because Riftbound keeps no copy of the shared data. From #963 on, a Loan holds a reference, and one that Pokémon doesn't know [pauses the Loan](#how-a-block-takes-effect-in-both-games).

- Restoring Riftbound to a dump from before slice 1 brings the old tables back. The restore command already runs Riftbound's migrations before it finishes, which removes them again.
- Restoring Pokémon to an older dump also restores older Friends and Blocks, as today. That now affects both games, so a newer Block would be missing in both. The recovery guide must say: turn the switch off, restore, turn it on when the owner has checked. A dump brings its own switch value back, so set it to off again before the API starts.

## Build slices

Each slice is one pull request to `dev` with an independent review. Slices 4 and 5 also get a security review.

```text
1. Retire Handles
2. Privacy ──> 3. Friends          4. Safe answers ──> 5. Signed question ──> #962
```

Build 4 first, or at least alongside 1 and 2. It closes a gap that is on the dev site today, and it is worth doing whatever the answer to question 1 is. 1, 2 and 4 don't touch each other. 2 and 3 don't need 1. #960 needs none of them.

### 1. Retire Riftbound's own Handles

The migration in [Retiring Riftbound's own Handles](#retiring-riftbounds-own-handles), and a check that keeps the tables from coming back.

- [ ] A Riftbound database with generated profiles loses them, and keeps every owner, Location, Holding, Deck and setting.
- [ ] The migration refuses and changes nothing for each kind of row it checks for.
- [ ] After it, a new collector's first request works on every route that can be a first request: Locations, Decks, settings, preferences, batch Add, Move and Collection Import.
- [ ] The previous Riftbound release passes its smoke test on the new schema.
- [ ] A fresh database and an upgraded one have the same schema.
- [ ] Pokémon's migrator doesn't run the file. Pokémon's schema and API snapshots are byte-identical.
- [ ] The guardrail check fails if a later core migration names one of the removed objects.

**Tests:** `test_riftbound_migrate.py` compares Riftbound's schema with the whole core baseline, and `test_riftbound_catalog_track.py` and `tests/tooling/test_riftbound_migrate.py` pin the file list. `api/tests/test_reads_without_owner_lock.py:131` counts profiles in both games' databases, so it keeps that check for Pokémon only. All four need planned edits, and the schema comparison names each removed object. The usual pull request check runs no API tests, so run every API test that uses Riftbound's database before the merge.

**Turn it off:** not needed. Nothing uses what it removes.

### 2. Privacy settings in Riftbound

Riftbound's Settings show the shared Privacy and Blocked Collectors sections.

- [ ] The Handle, Display Name and Invite Link in Riftbound are the ones in Pokémon. A change in either game shows in the other after its page reads again.
- [ ] The 30-day wait, the hourly limit and "taken" answers are the same in both games, and count together.
- [ ] Unblocking in Riftbound unblocks in Pokémon.
- [ ] With Pokémon's API stopped, the sections say they are unavailable, and Riftbound's Collection still works.
- [ ] A half-typed Handle or Display Name isn't lost without a warning. Riftbound's Settings page is removed from the screen when the collector leaves it, and Pokémon's isn't, so this needs its own work.
- [ ] A link can open Riftbound's Settings at Privacy or Blocked Collectors. `SETTINGS_SECTIONS` in `web/src/games/riftbound/navigation.ts` allows only `decks` and `sign-ins` today.
- [ ] With Riftbound off, Pokémon's Settings work as before.
- [ ] `check_web_boundaries.py` and `check_bundle_boundary.py` pass.

**Tests:** a browser spec with both games running, at desktop and phone widths, and the existing `social-profile.spec.ts` and `social-blocks.spec.ts`.

**Turn it off:** return to the previous web release. Nothing is stored.

### 3. Friends in Riftbound

The shared Friends drawer in Riftbound's header.

- [ ] The same Friends, Friend Requests and badge show in both games.
- [ ] Finding a collector, sending, accepting, declining and withdrawing a request, Remove Friend and Block all work from Riftbound, with Pokémon's messages.
- [ ] A Block or Remove Friend from Riftbound cancels the open Pokémon Loans and Trades it would cancel from Pokémon. The question lists them first, and says they are Pokémon's.
- [ ] The **Collection** button isn't shown. The shared drawer always draws it today, so it must become optional there.
- [ ] The drawer's link to Privacy and Blocked opens Riftbound's Settings at that section.
- [ ] A suspended collector can't send a Friend Request from Riftbound.
- [ ] No answer tells a Blocked collector that they are Blocked.
- [ ] Pokémon's drawer is unchanged, except for the sentence from [question 3](#3-should-remove-friend-and-block-say-that-they-apply-in-both-games) where Riftbound is on. Its specs pass.

The text that lists Loans and Trades is Pokémon code today (`games/pokemon/social/friendshipEnding.ts`). Move what both games need to `web/src/social/`.

**Tests:** a browser spec with two collectors and both games, `FriendsDrawer.test.ts`, `social-friends.spec.ts` and `social-unfriend.spec.ts`.

**Turn it off:** return to the previous web release.

### 4. Safe answers from Riftbound's service

The gateway stops passing on web pages from Riftbound.

- [ ] The gateway has a list of allowed types and refuses the rest, whatever the status code. The tests send `text/html` with and without a charset, `application/xhtml+xml`, `text/xml`, SVG, script, an unknown type and no type, each with 200, 404 and 500. None reaches the browser as something it would run. The gateway sets `nosniff` itself.
- [ ] JSON, error answers, both kinds of download and picture redirects work as before.
- [ ] Pokémon's answers are byte-identical.

**Tests:** `riftbound-gateway.test.ts`, with a fake Riftbound service that sends each type.

**Turn it off:** return to the previous gateway release. There is no switch, because it is a protection.

### 5. The signed question

Pokémon's internal route, its switch, the gateway's pass, Riftbound's client and `GET /api/riftbound/friends`. #962 uses that route to list whose Collections a collector can open. If one pull request is too large, split it: Pokémon's route and switch first, the rest second.

- [ ] With the switch on, Riftbound's answer lists exactly the Friends that Pokémon's Friends list shows.
- [ ] Right after a Block, from either side, or a Remove Friend, the next request leaves that person out.
- [ ] Each of these answers 503 with no names: the switch off, its row missing, Pokémon's API stopped, a time-out, an error status, a redirect (which isn't followed), broken JSON, another collector's answer, and `POKEMON_API_ORIGIN` not set.
- [ ] Each of these answers 401 from Pokémon: no pass, a malformed one, one more than 10 seconds old or ahead, one for another account, game, purpose or version, one signed with Riftbound's key or with `INTERNAL_AUTH_SECRET` itself, and a request signature, a budget signature and a Discover cursor's signature, each sent as a pass.
- [ ] The internal path never reaches a service from outside, signed in or out. The gateway answers 404, and nginx answers with the site's normal page. The tests include encoded and dotted forms such as `/api/..%2finternal/social/v1/friends`.
- [ ] A redirect from Pokémon's API to the internal path gets 401. A pass sent by a browser never reaches a service.
- [ ] Only listed Riftbound paths carry a pass. Pokémon's requests are byte-identical.
- [ ] Riftbound's service starts, and its Catalog and Collection work, with Pokémon's API stopped.
- [ ] The gateway refuses to start with Riftbound on and a secret shorter than 32 characters.
- [ ] An answer that arrives in time but is used more than three seconds after the question was sent gives 503.
- [ ] Riftbound's containers hold no new secret. The host test that lists who holds each secret passes unchanged.
- [ ] No log line holds a pass, or an account id. A planted value proves it.
- [ ] A dev clone starts with the switch off.
- [ ] A restore drill shows that the switch can be set to off after Pokémon's dump is back and before its API starts.
- [ ] The pull request records how long the question takes with 200 Friends, measured as the performance guide says.
- [ ] The recovery and dev guides say how to turn it on and off, and what to do after a restore.

**Tests:** a new API test for the route and its pass, a new Riftbound test for the client's failures, `riftbound-gateway.test.ts` (which today expects exactly three internal headers), `test_proxy_config.py`, `test_riftbound_host_deploy.py`, the clone policy tests, and one test with the real gateway and both services.

**Turn it off:** `scripts/social_sharing.py off`.

### How this meets #961

| Criterion | Where |
| --- | --- |
| An ADR records where the data is stored and how each game reads it | ADR 0031, once approved |
| The same Handle, Display Name and Friends in both games | Slices 2 and 3 |
| A Block or Suspension made in either game applies in both | A Block: slice 3, because there is one record. A Suspension has one place to be made, the owner's Report queue. Each later Riftbound feature must ask, through slice 5 |
| Riftbound's Handles are retired, and no Pokémon Handle or friendship changes | Slice 1 |
| An independent security review of the sharing | This plan's review, and one each for slices 4 and 5 |

## Proposed documentation changes

On approval, before slice 1:

- **ADR 0031** becomes accepted, with any changes the owner makes. **ADR 0023** gets a short amendment that points to it. **ADR 0014** gets a note that a game may pass the Friends in.
- **`CONTEXT.md`:**
  - **Friend:** a friendship covers every game. Friends can see each other's Collection in each game.
  - **Handle** and **Display Name:** one for each collector, the same in every game.
  - **Block:** applies in every game, whichever one it was made in.
  - **Suspension:** applies in every game.
  - **Hidden Location:** hidden in its own game. A Location belongs to one game.
- **`identity-migration-decisions.md`** gets a line at the top that says ADR 0031 replaced its answers on Handles, Blocks and Suspensions.

## Questions for Raian

### 1. May Riftbound's service ask Pokémon's API who someone's Friends are?

This is the design above. It is a new connection between two services that are kept apart today.

**Recommendation:** yes, with the pass, the small answer and the off switch.

| If you choose | What changes |
| --- | --- |
| Yes (recommended) | The five slices as written |
| Screens only for now | Build slices 1 to 4. One Handle and one Friends list work in both games. #962, #963 and #964 wait, because Riftbound can't show or lend cards without asking |
| Move identity to its own database | A new plan. It moves live Handles and Friends, and slices 1 and 5 change |

### 2. May Friends see your Riftbound cards straight away?

People accepted these Friends when there was only Pokémon. Once #962 ships, the same Friends could see their Riftbound Collection too.

**Recommendation:** tell each collector first. Until someone has seen a one-time note in Riftbound ("Your Friends can see your Riftbound Collection. You can hide a Location first."), their Friends see nothing of theirs there.

| If you choose | What changes |
| --- | --- |
| Tell them first (recommended) | #962 gains the note and one stored yes for each collector. Some Friends look empty until they next open Riftbound |
| Show it straight away | Nothing extra to build. Someone's Riftbound cards may be seen before they expect it |
| Off until each collector turns it on | #962 gains a setting. Few Collections will be visible at first |

### 3. Should Remove Friend and Block say that they apply in both games?

**Recommendation:** yes. Where Riftbound is on, add one sentence to both questions: "This applies in Pokémon and Riftbound." In Riftbound, the list of what gets cancelled also says "in Pokémon", for example "This cancels 1 open Loan in Pokémon that hasn't been handed over."

| If you choose | What changes |
| --- | --- |
| Yes (recommended) | One sentence in both games, in slice 3 |
| Only in Riftbound | Pokémon's screens stay exactly as they are |
| Say nothing | Someone may unfriend in Riftbound and be surprised that a Pokémon Loan was cancelled |

### 4. May one Loan or Trade mix games?

#964 asks this for Trades. #963 leaves it open for Loans. The answer affects this design, because the two games' cards are in different databases.

**Recommendation:** no. Each Loan and each Trade has cards from one game. Two people can still make one of each.

| If you choose | What changes |
| --- | --- |
| One game each (recommended) | Promises work in Riftbound as they do in Pokémon, in one transaction |
| Mixed | Two databases must agree on every step. If one is down in the middle, copies can stay promised or a swap can be half recorded. It needs its own design, and Pokémon could no longer ignore Riftbound being off |

## What I could not verify

- **Live counts.** I ran nothing against the dev site or production. The queries above are for the owner.
- **Speed.** I didn't measure the extra question. Slice 5 does.
- **The race rule for Loans.** It is reasoned, not run. #963 must prove it.
- **The web page risk.** I found it by reading the gateway's code and nginx's settings. I didn't build an attack, and I didn't check whether a proxy in front of the site adds a policy.
- **Riftbound's screens with the shared components.** I read their imports. I didn't build them into Riftbound.
- **Whether Riftbound's screens put text from its service into links or pictures.** Slice 4 doesn't cover that. Its security review should check.
