# Riftbound prices are TCGCSV market prices keyed by product and finish

**Status:** accepted. Built for [#1006](https://github.com/ry-cen/prizecheck/issues/1006). The spec, `docs/planning/riftbound-prices/spec.md`, has the source's facts and the later slices.

**Context.** Riftbound's Catalog comes from TCGCSV, which republishes TCGplayer's products. The daily card load already downloads the price files, because a price row is the only place the source names a finish. Pokémon's cards come from another source, so its prices need a reviewed Marketplace Mapping and a binding.

**Decision.**

- **[ADR 0019](0019-tcgcsv-daily-prices.md)'s rules apply to Riftbound.** The price is the market price, and low and mid never stand in for it. A price the source stops listing stays. No collector can refresh a price.
- **A price is keyed by TCGplayer product and finish.** A Riftbound Card Printing is its TCGplayer product, so [ADR 0007](0007-edition-marketplace-metadata-boundary.md)'s reviewed mapping doesn't apply. The finish is the one the price row names, Normal or Foil, whatever the Card Edition is called.
- **An approved version label can set a card's finish.** The owner chose Metal for the Metal prize cards and Foil for the serial-numbered T1 bundle cards. A load corrects such an Edition in place, as [ADR 0027](0027-owner-corrected-finish.md) does: its `descriptor` changes, and its id, `descriptor_key` and public reference stay. It never adds an Edition beside it, whatever finish the source names, and never removes one. The product's price keeps the source's finish.
- **Prices load in the Catalog job, in a transaction of their own after the cards.** A price problem never costs a card, and it ends the job with its own exit code, 5, so it is never silent. A second job would download the same files again, which the source asks us not to do.
- **The off switch is a row in Riftbound's database.** It works without a restart. A missing row means off, and a load never turns prices on.
- **Riftbound's price routes will set their own time limit.** The gateway's signed budget needs `INTERNAL_AUTH_SECRET`, which Riftbound must never hold.

**Considered options.** Keying by Card Edition would lose the price of a card held for review and of one whose finish is named later. Storing low, mid and high, as Pokémon does, would keep figures that no screen shows, and a later column fills on the next load. Reading prices out of the stored raw answers doesn't work: a day on which only prices change stores none.

**Consequences.** Cards held for review have prices before the owner accepts them. When a group loses most of its prices at once, the old ones stay until the owner accepts the loss with `--accept-missing-prices`. If TCGCSV stops, the last prices stay until the owner turns them off.
