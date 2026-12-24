# Riftbound version labels

**Status:** decided. On 2026-12-22 the owner approved every label recommended here, let a load ignore the seller's notes, and chose a command on the host for the cards that stay held ([#945](https://github.com/ry-cen/prizecheck/issues/945)).

Some card names end in a label in parentheses, such as "Sivir, Battle Mistress (Metal) (Prize Wall)". A card with a label that isn't approved is held for review and doesn't load.

## What approving a label does

- The card loads as another version of the card named before the label. It joins that card's Card Identity, and its own name keeps the label.
- Its rules text and card details must still match that card. If they don't, it alone stays held, even when that card is in another set.
- It may share a collector number with that card. Without the approval a shared number holds both, so approving some labels also released ordinary cards.

An approval covers a name's exact set of labels: "Metal, Prize Wall" is approved, and "Metal" alone is not. Only the owner approves a label, and decides with it whether the label [sets the finish](#labels-that-set-the-finish). To add one, add its entry to `APPROVED_LABELS` in `api/app/games/riftbound/catalog/normalize.py`, update the test that pins the list, deploy, and run the load with `--force`.

## Labels that set the finish

The source has only Normal and Foil, and often no price row for a prize card, so it can't say what finish these cards have. On 2026-12-24 the owner decided that their labels do ([#1006](https://github.com/ry-cen/prizecheck/issues/1006)):

| Labels | Finish |
| --- | --- |
| Metal, Prize Wall | Metal |
| Metal, Best Of | Metal |
| T1 Worlds Champion Signature Edition Bundle, Serial Numbered | Foil |

Every other label, the other T1 bundle labels included, takes the source's finish. The table is `FINISH_BY_LABELS`, next to `APPROVED_LABELS`, and only the owner adds to it.

- A new card with one of these label sets loads with that finish. A price row never adds another one.
- A card that is already in the Catalog is corrected by the next load, even if that load can't read the card. Its Card Edition stays the same one, so copies and Deck List lines stay where they are.
- If a card has several Editions, none is removed and no copy is moved. When none of them shows the finish yet, the Unspecified Variant gets it, if there is one. Every load names these cards.

## Alternate Art, Overnumbered and Signature

**Alternate Art** was approved earlier (2026-11-09) under its own rule and isn't in that list. If its details differ from the plain card, both are held. **Overnumbered** and **Signature** were approved on 2026-11-11 only when the same set had the plain card and both gave every detail explicitly. The approval of 2026-12-22 removed that condition.

## The list

Counts are from the source's data of 2026-12-21, loaded into a new database. "Before" is how many of the label's cards loaded before the approval. "Loads" is how many load now, with every approved label and with the seller's notes ignored.

| Label                                                        | Cards      | Before | Loads | Examples                                                                                                   | What it means                                                                  | Decision                                                              |
| ------------------------------------------------------------ | ---------- | ------ | ----- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Overnumbered                                                 | 101        | 39     | 89    | Kai'Sa, Daughter of the Void 299/298; Volibear, Relentless Storm 300/298; Jinx, Loose Cannon 301/298       | An extra-art version numbered above the set's size                             | Approved                                                              |
| Signature                                                    | 54         | 22     | 47    | Kai'Sa, Daughter of the Void 299\*/298; Volibear, Relentless Storm 300\*/298; Jinx, Loose Cannon 301\*/298 | The overnumbered art with a printed signature                                  | Approved                                                              |
| Metal, Prize Wall                                            | 49         | 0      | 49    | Kai'Sa, Daughter of the Void 247/298; Volibear, Relentless Storm 249/298; Jinx, Loose Cannon 251/298       | A metal card from an event's prize wall, non-foil                              | Approved                                                              |
| Metal, Best Of                                               | 37         | 0      | 37    | Kai'Sa, Daughter of the Void 247/298; Volibear, Relentless Storm 249/298; Jinx, Loose Cannon 251/298       | A metal card from "Best Of" events, foil                                       | Approved                                                              |
| Champion                                                     | 7          | 0      | 7     | Edge of Night 139/221; Guardian Angel 051/221; Rengar, Trophy Hunter 120/219                               | A prize version for an event's winner                                          | Approved                                                              |
| Top 8                                                        | 6          | 0      | 6     | Edge of Night 139/221; Guardian Angel 051/221; Long Sword 022/221                                          | A prize version for an event's top 8                                           | Approved                                                              |
| A                                                            | 6          | 0      | 6     | Fury Rune 007a/298; Calm Rune 042a/298; Mind Rune 089a/298                                                 | A first alternate art of a Rune in Origins                                     | Approved                                                              |
| B                                                            | 6          | 0      | 6     | Mind Rune 089b/298; Fury Rune 007b/298; Order Rune 214b/298                                                | A second alternate art of a Rune in Origins                                    | Approved                                                              |
| R01a to R06a (6 labels)                                      | 24, 4 each | 0      | 24    | Fury Rune R01a; Calm Rune R02a; Mind Rune R03a                                                             | An alternate art of a Rune in a later set. The label repeats the card's number | Approved                                                              |
| R01b to R06b (6 labels)                                      | 24, 4 each | 0      | 24    | Fury Rune R01b; Calm Rune R02b; Mind Rune R03b                                                             | A second alternate art of the same Rune                                        | Approved                                                              |
| R01c to R06c (6 labels)                                      | 12, 2 each | 0      | 12    | Fury Rune R01c; Calm Rune R02c; Mind Rune R03c                                                             | A third alternate art, in Unleashed and the Gift of the Rift Bundle            | Approved                                                              |
| Heartsteel Overnumbered                                      | 6          | 0      | 1     | K'Sante, Courageous 178/167; Aphelios, Exalted 179/167; Ezreal, Dashing 180/167                            | Radiance's overnumbered art with the Heartsteel theme                          | Approved                                                              |
| Heartsteel Signature                                         | 6          | 0      | 1     | K'Sante, Courageous 178\*/167; Ezreal, Dashing 180\*/167; Kayn, Unleashed 182\*/167                        | The same art with a printed signature                                          | Approved                                                              |
| K/DA Special Art Card                                        | 5          | 0      | 4     | Kai'Sa, Rebel SP4/005; Seraphine, Not Alone SP5/005; Ahri, Confident SP1/005                               | A Radiance special card with K/DA art                                          | Approved                                                              |
| T1 Worlds Champion Player Bundle                             | 5          | 0      | 5     | Ambessa, The Wolf T1A 001/005; Xin Zhao, Vigilant T1A 002/005; Galio, Indefatigable T1A 003/005            | A card from the T1 Worlds bundle                                               | Approved                                                              |
| T1 Worlds Champion Signature Edition Bundle                  | 5          | 0      | 5     | Ambessa, The Wolf T1S 001/005; Xin Zhao, Vigilant T1S 002/005; Galio, Indefatigable T1S 003/005            | A signed card from the dearer T1 bundle                                        | Approved                                                              |
| T1 Worlds Champion Signature Edition Bundle, Serial Numbered | 5          | 0      | 5     | Ambessa, The Wolf T1S 001/005; Xin Zhao, Vigilant T1S 002/005; Galio, Indefatigable T1S 003/005            | The same signed card stamped with a number from 1 to 2025                      | Approved                                                              |
| Starter                                                      | 4          | 0      | 4     | Annie, Dark Child 017/024; Master Yi, Wuju Bladesman 019/024; Lux, Lady of Luminosity 021/024              | The Legend from the Proving Grounds starter box                                | Approved                                                              |
| Ultimate                                                     | 2          | 0      | 2     | Baron Nashor 238/219; Packed Amphitheater 184/167                                                          | The rarest overnumbered version in a set                                       | Approved                                                              |
| Launch Exclusive                                             | 1          | 0      | 1     | Ahri, Alluring 066/298                                                                                     | A launch promo                                                                 | Approved                                                              |
| GG EZ                                                        | 1          | 0      | 1     | Teemo, Scout 197b/298                                                                                      | An organized play promo                                                        | Approved                                                              |
| Oversized                                                    | 7          | 0      | 0     | Fortified Position 279/298; Startipped Peak 288/298; Trifarian War Camp 294/298                            | A Battlefield printed larger than a normal card                                | Not approved. They are Battlefields printed larger than a normal card |
| Fist Bump Promo                                              | 1          | 0      | 0     | Buff // Buff, no number                                                                                    | A double-sided Buff token                                                      | Not approved. It is a token                                           |
| 272                                                          | 1          | 0      | 0     | Recruit (272) // Buff 272/298                                                                              | A number that tells two Recruit tokens apart, not a version                    | Not approved. It is a token                                           |
| 273                                                          | 1          | 0      | 0     | Recruit (273) // Buff 273/298                                                                              | The same, for the other Recruit token                                          | Not approved. It is a token                                           |

A label not in this list isn't approved either.

| Step                                            | Accepted | Held |
| ----------------------------------------------- | -------- | ---- |
| Before the approvals                            | 1,404    | 379  |
| With the approved labels                        | 1,600    | 183  |
| With the approved labels and the notes ignored  | 1,700    | 83   |

An earlier version of this page forecast 1,606 and 1,706. That forecast also treated Alternate Art as one of the new approvals, which it isn't: Alternate Art keeps its own rule.

## The seller's notes

Some cards have a sentence in their rules text that isn't a rule. The owner let a load ignore the known ones when it compares rules text. These three are ignored, only word for word and only as the first or last thing in the text:

1. "Disclaimer: This product page is for the Prize Wall printing of this Metal card. This card is only available as non-foil."
2. "Disclaimer: This product page is for the "Best of" printing of this Metal card. This card is only available as foil."
3. "Please Note: This card is part of a serialized printing that includes cards stamped from 1 to 2025. The number on the card you receive will vary from the number pictured in the listing unless otherwise shown in a Listing with Photo."

Any other sentence, or a changed wording of these, is a difference in the rules text and holds the card. They are in `SELLER_NOTES` in the same file as the labels.

The source has another such note on four Oversized cards: "This card is considered oversized - it is not the standard size for Riftbound cards." It isn't ignored, because Oversized isn't approved and those cards are held either way. A token, "Bomb // Gold (Full Art)", has a note of its own and is left out as a token.

Collectors don't see these notes. The database keeps the text as the source wrote it, and the card popup reads it through `catalog/rules_text.py`, which leaves the notes out (#947). It also leaves out "This card is considered oversized - it is not the standard size for Riftbound cards." and any other paragraph that starts "Disclaimer:" or "Please note:". Those are hidden from collectors only: a load still counts them as a difference.

## Cards that stay held

The owner accepts or rejects them with a command on the host; see [Settle a held card](../../operations/riftbound-dev-enablement.md#settle-a-held-card).
