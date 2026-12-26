# Trial of Riot's Riftbound API

**Status:** a trial and a recommendation. The owner hasn't decided anything here.

**Read against:** `dev` at `f7b6e957`, the dev site's Catalog loaded on 2026-12-25, and Riot's public pages on 2026-12-26.

This page reports what Riot's pages say. It isn't legal advice.

## The answer

**Don't switch now.** Stay with TCGCSV and TCGplayer's pictures, and apply to Riot for a key with Riftbound access. If Riot approves it, run this trial again, then plan option B: Riot for card facts and pictures, and TCGCSV for prices, finishes and TCGplayer ids.

- **The development key can't read Riftbound cards.** It is valid, but Riot's card address answered `403 Forbidden`. A Riot employee [wrote](https://github.com/RiotGames/developer-relations/issues/1200#issuecomment-7754325760) on 2026-12-16 that Riftbound addresses "are not available to Development API keys right now".
- **So there is no comparison with Riot's cards.** Nobody has yet matched our 1,713 cards to Riot's. The counts below describe our side only, or come from other developers' public reports.
- **Riot alone can't replace TCGCSV.** Riot documents no finish, no price and no TCGplayer id. Prices and **Buy on TCGplayer** need all three.
- **Staying doesn't meet Riot's written rule.** No option meets it without an approved key.

## What the trial did

Two calls, both on 2026-12-26 at 10:53 UTC, each with the key in the `X-Riot-Token` header:

| Address | Answer | Limits in the answer |
| --- | --- | --- |
| `americas.api.riotgames.com/riftbound/content/v1/contents?locale=en` | `403`, message "Forbidden" | None sent |
| `na1.api.riotgames.com/lol/status/v4/platform-data` | `200` | 20 calls a second, and 100 every 2 minutes |

The second address is the League of Legends server status. It shows that the key works and that the refusal concerns Riftbound. Riot's `403` gives no reason, so the reason comes from its employee's comment, not from the answer.

The other two regions, Asia and Europe, weren't tried.

## 1. Terms

| Key | Allowed use | How long it lasts | Limits |
| --- | --- | --- | --- |
| Development | "to tinker with the Riot Games API and potentially develop a prototype". "You may not maintain a public product with a development API key" | "deactivate every 24 hours" | The answer said 20 a second and 100 every 2 minutes. The API Terms of 2013 say 10 every 10 seconds |
| Personal | "just the developer or a small private community". Not "for public consumption", and open tests count as public | No expiry stated | 20 a second and 100 every 2 minutes |
| Production | "large communities or the Internet as a whole" | No expiry stated | 500 every 10 seconds and 30,000 every 10 minutes to start |

Sources: [portal documentation](https://developer.riotgames.com/docs/portal) and [API Terms](https://developer.riotgames.com/terms).

**This trial was allowed.** Trying the API for a prototype is what a development key is for.

**Getting Riftbound access**

- Riot's employee [said](https://github.com/RiotGames/developer-relations/issues/1200#issuecomment-7754325760) that other key types can be approved for Riftbound "even without a sample app".
- The [December 2026 update](https://developer.riotgames.com/devrel-update-december-2026.html) says Riot approved "several hundred Personal key requests in the past few days, including for Riftbound!" It also says that some people have waited more than 12 months.
- The application asks for a name and contact details, a description, where the app will be offered, its platforms, and a web address. A "working prototype or detailed mock-up" is accepted ([Riftbound page](https://developer.riotgames.com/docs/riftbound)).
- Choose Riftbound as the product. A developer reported that the list doesn't offer it. Riot's employee [answered](https://github.com/RiotGames/developer-relations/issues/1240#issuecomment-8002713450) on 2026-12-23 that requests wait until after the holidays, and to send a new one "with Riftbound as the selected product". The developer replied the next day that Riftbound still isn't in the list, and Riot hasn't answered that. In another case, the same employee [moved an approved League of Legends app to Riftbound](https://github.com/RiotGames/developer-relations/issues/1200).
- Riot's pages disagree about small apps. The portal offers personal keys for a small private community. The [Riftbound policy](https://developer.riotgames.com/policies/riftbound) lists "Apps with a small, personal audience" as a use it doesn't approve.

A public PrizeCheck needs a production key. A personal key could cover the next trial.

## 2. Data

Riot [documents](https://developer.riotgames.com/apis#riftbound-content-v1) one address, which returns every set and card in one answer.

| Part | Documented fields |
| --- | --- |
| Whole answer | `game`, `version`, `lastUpdated`, `sets` |
| Set | `id`, `name`, `cards` |
| Card | `id`, `collectorNumber`, `set`, `name`, `description`, `type`, `rarity`, `faction`, `stats`, `art`, `flavorText`, `tags`, `subtitle`, `effect` |
| Stats | `energy`, `might`, `cost`, `power` |
| Picture | `thumbnailURL`, `fullURL`, `artist` |

- **The documentation is out of date.** Developers with access report other fields, such as `media` in place of `art` ([#1093](https://github.com/RiotGames/developer-relations/issues/1093)), and `tagIds`, `cardTypeIds`, `domainIds` and `orientation` ([#1226](https://github.com/RiotGames/developer-relations/issues/1226)).
- **Language.** "During beta only en available."
- **Finish.** No documented field names one.
- **Sets.** Six appear in public reports: Origins, Proving Grounds, Spiritforged, Unleashed, Vendetta and Radiance. I can't tell whether Riot's answer has others.
- **Card count.** Unknown.

**What identifies a card.** Each card has an `id`, but I couldn't see one, and its format is unconfirmed. The public reports name cards by their printed code, a set code and number:

- `RAD-001/167` is an ordinary card.
- `RAD-020a/167` is an Alternate Art.
- `SFD-227*/221` is a Signature.
- `RAD-SP3/005` is a special card, and `VEN-T01` is a token.

Riot's [public card gallery](https://playriftbound.com/en-us/card-gallery/) holds both an id and a printed code, such as `unl-131-219` and `UNL-131/219`. The API may differ.

The documented `collectorNumber` is a whole number, so it can't hold `020a` or `227*`. With set and number alone, a card with a letter or star looks the same as the card without it, and `SP3` or `R03` may look the same as card 3. A join needs the printed code, or an id that contains it.

Riot promises nothing about how stable its ids are. Don't use one as our own id. Store it beside our card, where it can be replaced or deleted.

**Known mistakes.** The author of OpenRift compared API version 1.5.21 with their own catalogue on 2026-12-10, checked the differences against card pictures, and reported mistakes in all six sets (issues [1221](https://github.com/RiotGames/developer-relations/issues/1221) to [1226](https://github.com/RiotGames/developer-relations/issues/1226)). Radiance has the most: many cards lack tags, and some have the wrong type or none. All six issues were open when read. Our deck check reads types and tags, so Riot's facts would need checking before we rely on them.

## 3. Coverage against our cards

| Asked for | Result |
| --- | --- |
| Matched | Not measured. The key has no access |
| Only ours | Not measured |
| Only Riot's | Not measured |
| Conflicting facts | Not measured |

### What the public reports show

The six issues name 287 printed codes. I matched them to our cards by set and collector number:

| Result | Codes |
| --- | --- |
| In our Catalog | 259 |
| Held for review on our side | 18 |
| Not ours | 10, all tokens, which we leave out on purpose |

Every code that isn't a token found a card. So a join by printed code should work, if the API gives that code. **This isn't a coverage figure.** The codes were reported because those cards had mistakes, and they are only part of each set. The names can't confirm a match alone, because the reports often shorten them: their "Mordekaiser" `RAD-020/167` is our "Mordekaiser, Twice Slain".

### Signs that Riot lacks some of our cards

- **Legends.** [One report](https://github.com/RiotGames/developer-relations/issues/1221) counts 145 Legends in the API. We have 154 in the same six sets, held cards included. The gallery lacks exactly nine of ours, all Radiance Signature Legends, so the API probably lacks the same nine.
- **The gallery.** It has 145 Legends too. It also lacks 74 of our 1,422 loaded cards in those sets: 66 Runes, 7 Radiance Signature cards (6 of them Legends) and 1 Alternate Art. The gallery isn't the API, so this is a clue and not a measurement.

### Our side, ready to match

We have 1,713 cards and 2,326 Editions: 1,581 Foil, 659 Normal and 86 Metal. Another 70 cards are held.

| Group | Cards | What to expect |
| --- | --- | --- |
| In the six sets | 1,422 | Each has its own set and number, so each can match at most one printed code |
| Promos, judge cards and the Gift of the Rift bundle that reuse a six-set number and name | 255 | **The printed code can't tell them from the ordinary card**, unless Riot lists them separately |
| Other promos and bundles with a number of their own | 36 | Unknown. No public report names them |

The 255 cards share 194 numbers. One number can have three extra versions, such as an event promo and two Metal prizes.

| Kind | Loaded | In the six sets | What is known about Riot |
| --- | --- | --- | --- |
| Alternate Art, by label | 104 | 103 | Codes seen, with `a` after the number |
| Overnumbered | 91 | 91 | Codes seen |
| Signature | 49 | 49 | Codes seen, with `*` after the number |
| Metal prize cards | 86 | 0 | None seen. All 86 reuse an ordinary card's number |
| Runes | 102 | 96 | Codes seen for some. The other 6 are in the Gift of the Rift bundle |
| Bundles | 30 | 0 | None seen |
| Promos and judge cards | 261 | 0 | None seen. Includes the 86 Metal cards |
| Tokens | 0 | 0 | Codes seen. Riot would add these |
| Unreleased cards | Not marked | Not marked | No documented field marks them |

These kinds overlap, so the rows don't add up to 1,713. "Signature" leaves out the signed T1 bundle, which is under Bundles.

### The 70 held cards

- 53 are ordinary numbered cards in the six sets, so Riot probably lists most of them. Two of them share the number `179*/167` in Radiance.
- 17 are the rest: 7 Oversized Battlefields, 4 promos, 3 tokens and 3 other bundle cards.
- Most are held because the rules text or details differ between two versions of one card. Riot's official text could settle some of those. It can't do so by itself, because the owner decides each held card.

### Finish

Riot documents no finish. Of our 1,713 cards, 613 have both Normal and Foil, and those two finishes have different prices. TCGCSV's price rows remain the only source we have for this. Our Metal finish comes from TCGplayer's product names, which Riot doesn't have.

## 4. Pictures

- **Which cards have one:** not measured.
- **Where they are:** unconfirmed. In [#1093](https://github.com/RiotGames/developer-relations/issues/1093), developers with access ask which host the picture addresses belong to, and nobody from Riot has answered.
- **Size and format:** unconfirmed for the API, which may use other addresses. Pictures in Riot's public card gallery are PNGs, and most file names say 744 by 1,039 pixels. I requested the headers of 12: they range from about 250 KB to 1.3 MB, with a median of about 840 KB. All 12 answered without a key or sign-in, and let a browser keep the picture for up to a year. Ours from TCGplayer are 200 or 400 pixels wide.
- **Known faults:** the reports list Spiritforged's Battlefields turned sideways, a wrong signature colour on Unleashed's signed cards, and one Vendetta card with an old name.
- **Storing or linking them:** Riot's pages give no rule on either. The 2013 terms allow "displaying such Game Information to end users". Ask Riot before we store copies.

At that size, these pictures are too big for a gallery of cards. They would need smaller copies, which means storing them, or a smaller size from Riot.

## 5. Freshness and running it

- **Announcements.** I found no Riftbound notice of changes. The answer carries `version` and `lastUpdated`. Riot posts other changes on its blog and social accounts, and its December update admits that some aren't announced "until after a breaking change goes out".
- **A daily load.** One call a day is enough, far under any limit. The load would compare `version`, and stop if nothing changed. It would check the whole answer before using it, and wait as long as `Retry-After` says after a `429`.
- **An expired or revoked key.** The load gets `401` or `403`. It should keep the last good cards, fail visibly and never empty the Catalog. A development key stops every 24 hours, so it can't run a daily load.
- **If Riot ends our access.** The API Terms say to delete all "Game Information" we hold. Riot's facts and pictures must therefore be removable without touching a collector's copies, Decks or Locations.

## The options

| | A. Stay | B. Riot for facts and pictures, TCGCSV for prices | C. Riot for pictures only | D. Riot only |
| --- | --- | --- | --- | --- |
| Needs an approved key | No, but Riot asks for one | Yes | Yes | Yes |
| Riot's rule on assets | Doesn't meet it | Meets it only if every card shown comes from Riot | Doesn't meet it. Card facts stay unofficial | Meets it |
| Existing cards and Decks | No change | Copies and Decks stay. Text, pictures and Deck legality can change, and some cards may need hiding | Only pictures change | 255 cards may merge into others, and 36 or more may have no match |
| Prices, finishes and Buy | No change | No change | No change | Lost |
| Work | None | 5 slices, or 6 with a picture store | 3 slices, or 4 with a picture store | At least 6 slices, with a data migration |

Riot's [rule](https://developer.riotgames.com/docs/riftbound) is: "Your App may only use Riftbound assets (including cards) provided by the Riot API. No external or unofficial materials." The same page asks for "either a written license from us or a valid App-specific API key".

**D fits the rule most plainly.** B fits if cards that Riot doesn't list are hidden or Riot allows them, and if a price isn't an "asset". A and C don't fit.

**Do market prices raise a problem of their own?** Riot's Riftbound pages don't mention prices or marketplaces. A price isn't clearly an asset, but "No external or unofficial materials" is broad, so ask Riot. TCGCSV and TCGplayer have terms of their own, which a Riot key doesn't change ([prices spec](../riftbound-prices/spec.md)).

### A. Stay

- **Work:** none.
- **Risks:** Riot can object at any time. TCGplayer can block its pictures, and TCGCSV can stop.

### B. Riot for card facts and pictures, joined to TCGCSV

Our card keeps its TCGplayer product id and its own id. Riot's record sits in a separate table that points to our card.

1. Run this trial again with an approved key, and count real matches.
2. Load Riot's cards into their own table once a day. Collectors see nothing yet.
3. Join them by printed code, then check the name. Send every doubtful match to the owner.
4. Show Riot's text and facts on matched cards, with the notices Riot asks for.
5. Build a picture store for smaller copies, if Riot's thumbnail is too big for a gallery and Riot allows copies.
6. Show Riot's pictures, and remove TCGplayer's.

- **Risks:** Riot's data has known mistakes. The 255 cards that reuse a number would show the ordinary card's picture, which may be wrong for a Metal or promo version. If Riot's rule is strict, the 291 cards outside the six sets, and any six-set card that Riot doesn't list, would need hiding or Riot's permission.
- **Existing collectors:** copies, Decks and prices stay. Some names, text and pictures would change. A corrected type or tag could change whether a Deck is legal.
- **Decisions to revisit:** [ADR 0020](../../adr/0020-card-art-store.md). For Riftbound it says that pictures are TCGplayer's, "linked, never copied", and that its API has no outbound access and no storage volume. A picture store changes both.

### C. Riot for pictures only

1. Run this trial again with an approved key.
2. Load Riot's picture addresses and join them, as in B.
3. Build a picture store, on the same conditions as in B.
4. Show Riot's pictures, and remove TCGplayer's.

- **Risks:** nearly all of B's work on joining, and still outside the rule. It would make sense only as a step towards B.
- **Existing collectors:** pictures change and nothing else does.
- **Decisions to revisit:** [ADR 0020](../../adr/0020-card-art-store.md), as in B.

### D. Riot only

1. Run this trial again with an approved key.
2. Load Riot's cards.
3. Match all 1,713 cards to Riot's, and have the owner decide the rest.
4. Move every collector's copies and Deck lines to the matched cards.
5. Replace finishes, which Riot doesn't name.
6. Remove prices, Deck cost and Buy.

- **Risks:** it is the only option that can lose something a collector recorded, such as which promo version they own. It removes features that shipped this month.
- **Existing collectors:** the worst result of the four.
- **Decisions to revisit:** [ADR 0020](../../adr/0020-card-art-store.md), and [ADR 0030](../../adr/0030-riftbound-prices-by-product-and-finish.md) on prices by product and finish.

## Questions for the owner

1. **Have you already registered PrizeCheck for Riftbound in Riot's portal?** An approved product has its own key, which may have access.
2. **If not, will you apply?** I recommend yes. Only you can, because the form asks for your name and contact details. The [publishing spec](https://github.com/ry-cen/prizecheck/pull/1071) also recommends applying, and explains that Riot could refuse and ask you to stop.
3. **When you apply, will you ask Riot these three things?**
   - May the app show TCGplayer market prices and link to TCGplayer?
   - May it list promo and prize cards that the API doesn't have?
   - May it store smaller copies of the API's pictures?

## What I couldn't confirm

- Anything inside Riot's real answer: the card count, sets, finishes, picture addresses, and how often it changes.
- Whether Riot lists promos, prize cards, bundles or unreleased cards.
- The format of Riot's ids, and whether they ever change.
- How Riot would answer an application from PrizeCheck, or how long it would take.
- The portal's signed-in pages, which I didn't open.

## How our cards were counted

I read the dev site's Riftbound database in read-only transactions on 2026-12-26, before 11:00 UTC, and wrote nothing. A card counts as reusing a number when its collector number and its name without labels both equal those of a card in the six sets, held cards included. I read Riot's public gallery page once. Riot's answers, the gallery page, our card list and the scripts stayed outside the repository.
