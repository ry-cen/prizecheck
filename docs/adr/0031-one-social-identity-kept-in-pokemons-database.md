# One social identity for every game, kept in Pokémon's database

**Status:** proposed on 2026-12-26 for [#961](https://github.com/ry-cen/prizecheck/issues/961). Not accepted until the owner approves it. The owner decided on 2026-12-22 that both games share one Handle, one set of Friends, and Blocks and Suspensions that apply in both. This ADR decides only where that data is stored and how each game reads it. The full plan is in [the spec](../planning/shared-social-identity/spec.md).

**Context.** Each game has its own database ([ADR 0023](0023-split-core-and-games-by-composition.md)). Pokémon's holds the accounts and sessions, and every collector's Handle, Display Name, Friends, Blocks and Suspension. Riftbound's was made from the shared baseline, so it has the same social tables. A trigger there gives each collector a second, random Handle. No Riftbound route or screen reads it.

**Decision.**

- **One copy.** Handles, Display Names, Invite Links, Friends, Friend Requests, Blocks, Suspensions, Open discovery, Reports and moderation stay in Pokémon's database. Pokémon's API stays the only writer. Riftbound's database keeps no copy, not even for a short time. The one exception is the record of a Loan or a Trade, which names its two collectors and holds a random reference. A published Deck may later hold a random reference too ([#1041](https://github.com/ry-cen/prizecheck/issues/1041)). It is never used to decide what they may do.
- **A game keeps what belongs to its cards.** Hidden Locations, For trade Locations, Loans, Trades, their promises and their notifications stay in that game's database.
- **Screens call Pokémon's API directly.** Riftbound's pages are on the same address with the same sign-in. They use the existing `/api/profile` and `/api/social` routes for names, Friends and Blocks. Riftbound's service takes no part.
- **Riftbound's service asks a signed question.** When it needs to know who a collector's Friends are, it asks Pokémon's API over the private network. The gateway gives it a pass for that request: a signature over the collector's id, the purpose and the time, valid for 10 seconds. The key for the pass is derived from `INTERNAL_AUTH_SECRET`, which Riftbound never holds. Riftbound can carry a pass but can't make one.
- **The answer is small.** The Friends answer holds account ids only. Later questions, for Loans and Trades, add the Display Names of one pair at a time, and the collectors near the one who asks. No answer holds a Handle or an Invite Link, or says that there is a Block, who made it, or why someone is missing. From the later answers, a compromised Riftbound could still guess that a Block or a Suspension exists. The spec lists what it could reach.
- **No answer means no.** If the question fails, times out or gets an answer Riftbound can't read, the whole social request fails with 503. Riftbound never uses an older answer, never shows an empty list instead, and never falls back to its own database. An answer is used for one request and then forgotten.
- **Pokémon never calls Riftbound.** It works the same when Riftbound is off, broken or absent.
- **A Block doesn't wait for Riftbound.** It takes effect when Pokémon's database commits it. The next question sees it. An agreement that Riftbound was saving at that moment is found and cancelled afterwards, by a rule that doesn't depend on a message arriving. Pokémon makes that rule's reference under the same locks a Block takes. The spec describes it, and [#963](https://github.com/ry-cen/prizecheck/issues/963) builds it.
- **Riftbound's own social tables are removed**, so a query that wrongly looks there fails with an error. An empty Block table would answer "no Block".

**Rejected.**

- **Moving identity to a sign-in database.** No separate one exists. Sessions are in Pokémon's database too. Creating one means moving live Handles, and 13 Pokémon modules read them. It would also need a copy in each game.
- **A separate social service and database.** A Block cancels Pokémon Loans and Trades in one transaction today. This would split that transaction for the game that works now, and add a service to run, back up and secure.
- **Letting Riftbound's database role read Pokémon's database.** It is fast, but the database can't tell which collector is asking. A compromised Riftbound could read everyone's Friends. It also reverses ADR 0023's rule that no Pokémon database lets that role connect, and it would stop working if the games move to separate servers, which the owner wants to keep possible.
- **Copying Friends and Blocks into Riftbound.** A copy can be late. A late Block is an ignored Block.
- **The gateway adding the Friends list to each Riftbound request.** Riftbound would then have to trust a list read before its own work started, and the gateway would have to learn each game's social rules.

**Consequences.**

- Riftbound's social screens stop working while Pokémon's API is down, for example during a deploy. Its Catalog, Collection and Decks keep working. Riftbound already needs Pokémon's database for sign-in.
- One Pokémon backup covers the shared identity. Restoring an old one can bring back a lifted Block or lose a new one in both games. Today that affects Pokémon alone.
- In Riftbound, friendship and copies are read in two steps, not in one statement as [ADR 0014](0014-friend-reads-and-two-owner-loans.md) has it. A read may finish with a friendship that ended up to three seconds earlier, counted from when the question was sent. The time limit is enforced. The module `social.friend_copies` stays the only reader of another collector's copies, and takes the Friends as an argument.
- Changes to social tables go in Pokémon's migrations, never in the core track, because Riftbound's database no longer has those tables.
- The two services can run different releases for a while, so the question has a version in its path.
- The gateway must stop passing on web pages from Riftbound's service. Today it relays any content type on the site's own address.

**Changes to earlier decisions, once accepted.**

- ADR 0023: this settles IM-3 (Pokémon's API keeps writing Handles), IM-4 (Display Name is shared), IM-5 and IM-17 (no feed and no copy), and IM-16 (no other service can change shared identity). It adds one signed value to the user id in the third amendment. IM-7, how a service proves the owner, stays open. Riftbound's schema stops matching the whole core baseline.
- [identity-migration-decisions.md](../planning/shared-core/identity-migration-decisions.md) says a Block and a Suspension stay per game. The owner's decision of 2026-12-22 replaced that.
