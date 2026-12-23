# Turn Riftbound on for dev

These steps run Riftbound's backend beside Pokémon's on the dev host. One setting controls it, and production refuses that setting. Run every command on the dev host as root, except where a step says otherwise:

```bash
P=/srv/prizecheck-dev/bin/prizecheck-deploy.sh
```

## Turn it on

1. Install the host files from the commit you will deploy. See [Updating the host files](../deployment-dev.md#updating-the-host-files). They include `compose.riftbound.yml`. That guide writes the host as `ryan-dev-vm`. Use `prizecheck-dev` instead.
2. Run `openssl rand -hex 32` twice. Add the two values and the switch to `/srv/prizecheck-dev/prizecheck.env`:

   ```text
   PRIZECHECK_RIFTBOUND=on
   RIFTBOUND_POSTGRES_PASSWORD=<first value>
   RIFTBOUND_INTERNAL_AUTH_SECRET=<second value>
   ```

3. Enable the nightly backup timer, then check the configuration. A host that serves a clone runs that timer only while Riftbound is on, so `check-config` fails until `setup` has enabled it.

   ```bash
   bash $P setup
   bash $P check-config
   ```

4. Read the SQL that creates Riftbound's role and database, then run it:

   ```bash
   bash $P riftbound-provision
   bash $P riftbound-provision --apply
   ```

5. Run **Deploy dev**. If the current release already contains Riftbound, run `bash $P riftbound-apply` instead.

A deploy starts Pokémon first and Riftbound last. If Riftbound fails, the job fails and Pokémon keeps serving the new release. Riftbound goes back to its last good release, or stays stopped if it has none. Fix the cause in the log, then run `riftbound-apply`.

After you change either Riftbound secret, run `riftbound-provision --apply`, then `riftbound-apply`.

## Load the cards

```bash
bash $P riftbound-tool /app/scripts/riftbound_catalog_job.py
```

The current release must include `scripts/riftbound_catalog_job.py`. The job exits 0 when the cards are loaded or nothing changed. You can run it again.

After a load, the job prints `no change` until TCGCSV publishes again. A new release does not change that. After a release that changes how cards are read, load them again with `--force`:

```bash
bash $P riftbound-tool /app/scripts/riftbound_catalog_job.py --force
```

### Cards held for review

The load doesn't guess about a card it isn't sure of. It holds the card, and the Catalog shows it as it was last accepted, or not at all if it never was. The job prints how many cards it accepted and held:

```text
riftbound-catalog: cards: 1700 accepted, 83 held for review, 32 left out as tokens, 86 left out as sealed products, 0 retired, 0 missing from the source and kept
riftbound-catalog: held for review, by first reason: card details differ 35, rules text differs 27, number or card type missing or unclear 9, version label not approved 7, number shared with another product 5
```

After the deploy that adds the rules and version labels of [#945](https://github.com/ry-cen/prizecheck/issues/945), run the `--force` load once. It also restates what the database remembers of each card's rules text, so cards that are already loaded stay loaded. If you roll back to an earlier release after that load, don't run a load there: it would hold most cards that have a keyword. They would stay in the Catalog, and the next load with the newer release settles them.

### Settle a held card

The owner accepts or rejects a held card with `riftbound_held_cards.py`. It runs the way the load does. It never asks a question, and it changes nothing on the site by itself.

1. List the held cards. The first column is the card's ID.

   ```bash
   bash $P riftbound-tool /app/scripts/riftbound_held_cards.py list
   ```

2. Look at one. It prints why the card is held, what differs from the card it would join, and a code for exactly what it showed.

   ```bash
   bash $P riftbound-tool /app/scripts/riftbound_held_cards.py show 123456
   ```

3. Accept or reject it with that code and a note. Without `--apply` the command prints what it would record and records nothing. Add `--apply` to record it.

   ```bash
   bash $P riftbound-tool /app/scripts/riftbound_held_cards.py accept 123456 1a2b3c4d --note "Same card, older wording" --apply
   ```

4. Run the card load. The decision counts from then on, and the load doesn't need `--force`.

If the card, or the reason it is held, changed after you looked, the command records nothing and says so. Run `show` again. If it says a card load is saving its cards, try again in a few minutes.

`list --decided` shows every decision. To change one, run `show` and then `accept` or `reject` again, also for a card that is already settled.

How decisions work:

- A decision counts from the next load that can read the card's set, and stays until the source changes the card.
- An accepted card can be held once more if the load finds a difference the owner wasn't shown, for example when two cards accepted together have different rules text. The held card then shows the difference. The same happens to a reprint that loaded because of a decision about another card, if that card changes and is decided again.
- A decision about one card can release other held cards of the same name, because it settles what they are compared with. The command names them before it records anything.
- Rejecting a card that has already loaded, or changing an acceptance to a rejection, doesn't take any card out of the Catalog.
- Accepting a loaded card that changed its name, number or set keeps the ones the Catalog already shows.

A version label such as "Metal" needs the owner's approval before any card with it loads by itself; see [version-labels.md](../planning/riftbound/version-labels.md).

### Card type, domain and cost filters

The deploy that adds these filters needs no extra step. Its migration, `riftbound/007_card_facts.sql`, reads the values from the cards that are already loaded. Later loads keep them current.

If cards ever show without a type, domain or cost that they should have, run the `--force` load above. It writes the values again for every card it accepts, even when nothing else changed. A card that is held for review keeps the values it had.

### Might, rarity and rules text

The migration behind the card popup's details, `riftbound/011_card_details.sql`, fills most loaded cards. It leaves out a card that was ever held or flagged for review with another version of its record, because the stored text may not be the accepted one. Run the `--force` load above once after the deploy that adds it. Until then the popup leaves out what it doesn't know.

### Facts for the Standard check

The migration `riftbound/010_format_facts.sql` adds the facts the Standard check needs ([#959](https://github.com/ry-cen/prizecheck/issues/959)) to the cards already loaded. After that deploy, run the `--force` load once. It fills in the cards the migration had to leave out, except any that are held, that you rejected or that the source no longer lists. Those stay unknown. No card counts as held until a load has run. If the same deploy adds #945, the load it asks for above is this one.

If you go back to an earlier release, it runs with the new columns and doesn't write them. After you return to this release, run the `--force` load again. Until you do, a card that release changed can check wrongly.

To see what the check still can't tell, run the audit. It writes nothing:

```bash
bash $P riftbound-tool /app/scripts/riftbound_format_audit.py
```

It lists:

- bans and the extra-Legend card, if the Catalog has no card with that name;
- sets that are only in the rules or only in the Catalog;
- cards held for review in every version;
- cards with reviewed facts that aren't in the Catalog, which can be because they are held;
- cards missing a fact the check needs.

It exits 2 if a name or a set in the rules isn't in the Catalog. Missing facts alone don't fail it: those cards check as unknown. The owner's corrections are in `api/app/games/riftbound/formats/rules/reviewed_facts.toml`, which says how to approve one. [Keep Riftbound's Standard rules up to date](riftbound-format-rules.md) explains each line of the audit and has the steps for bans, set releases and rotations.

## Turn the card pictures off

Riftbound's card pictures are links to TCGplayer's own files. To stop showing them, for example after a takedown request, run:

```bash
bash $P riftbound-tool /app/scripts/riftbound_pictures.py off
```

Every card then says "Artwork unavailable" from its next load. Nothing restarts. Run it with `on` to show the pictures again, or with neither to print the current state.

## Check it

`bash $P status` prints Riftbound's release. From a checkout on any tailnet machine, check the site itself:

```bash
python3 scripts/riftbound_dev_smoke.py https://prizecheck-dev.tail791645.ts.net
```

To check signed-in reads too, copy the `Cookie` request header from a signed-in browser into a variable. `read -rs` keeps it out of your shell history:

```bash
read -rs RIFTBOUND_SMOKE_COOKIE && export RIFTBOUND_SMOKE_COOKIE
python3 scripts/riftbound_dev_smoke.py https://prizecheck-dev.tail791645.ts.net --cookie-env RIFTBOUND_SMOKE_COOKIE
unset RIFTBOUND_SMOKE_COOKIE
```

## If a collection looks empty

Riftbound stores a collection under the signed-in user's ID. Clones share production's user IDs, but the `base` dataset has its own. A collection made on `base` looks empty while dev serves a clone, and a collection made on a clone looks empty while dev serves `base`. Nothing is lost. The `base` collection returns when dev serves `base` again, and the clone collection returns when dev serves any clone.

## Back up

The nightly `backup` and every deploy that migrates Riftbound write a dump to `backups/riftbound/`, whichever dataset is active. The newest ten nightly and the newest ten pre-deploy dumps stay, whatever their age. To make one now, run `bash $P backup`. Copy `backups/` off the host, because these dumps are the only copy.

## Prove that a dump restores

```bash
bash $P riftbound-restore --drill /srv/prizecheck-dev/backups/riftbound/FILE.dump
```

The drill restores into a separate database, prints the last migration and the table and row counts, then drops that database. The live database is not touched. A Pokémon dump is refused.

## Restore for real

Run the same command without `--drill`. It stops Riftbound, puts the restored database in place, applies any newer migrations and starts Riftbound. The database it replaced stays under a dated name, which the command prints. When you no longer need it, drop it from `bash $P psql`, or from `bash $P compose exec db psql -U prizecheck -d postgres` on a host without a clone.

## Turn it off

1. Set `PRIZECHECK_RIFTBOUND=off`. The two secrets can stay.
2. Stop Riftbound, and let `setup` select the timers again:

   ```bash
   bash $P riftbound-apply
   bash $P setup
   ```

3. From a checkout, confirm that the site answers 404:

   ```bash
   python3 scripts/riftbound_dev_smoke.py https://prizecheck-dev.tail791645.ts.net --off
   ```

The database and its dumps stay.

## Turn it on again

1. Set `PRIZECHECK_RIFTBOUND=on`.
2. Run these commands. A clone or a `db-restore` that ran while Riftbound was off made a database that Riftbound's role can reach. Riftbound does not start until `riftbound-provision --apply` has closed that database.

   ```bash
   bash $P setup
   bash $P riftbound-provision --apply
   bash $P riftbound-apply
   ```
