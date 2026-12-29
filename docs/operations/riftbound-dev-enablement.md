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

3. Enable the nightly backup and [daily card load](#the-daily-card-load) timers and make the [public folder](#publishing), then check the configuration. `check-config` fails until `setup` has done all three.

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
6. Write the [public files](#install-the-folder) once (step 4 there).

A deploy starts Pokémon first and Riftbound last. If Riftbound fails, the job fails and Pokémon keeps serving the new release. Riftbound goes back to its last good release, or stays stopped if it has none. Fix the cause in the log, then run `riftbound-apply`.

After you change either Riftbound secret, run `riftbound-provision --apply`, then `riftbound-apply`.

## Load the cards

```bash
bash $P riftbound-tool /app/scripts/riftbound_catalog_job.py
```

The current release must include `scripts/riftbound_catalog_job.py`. The job loads the cards, then their [prices](#prices). It exits 0 when both are loaded or nothing changed. You can run it again.

After a load, the job prints `no change` until TCGCSV publishes again. A new release does not change that. After a release that changes how cards are read, load them again with `--force`:

```bash
bash $P riftbound-tool /app/scripts/riftbound_catalog_job.py --force
```

### The daily card load

`prizecheck-riftbound-refresh.timer` runs the job above once a day, between 05:00 and 05:30 UTC, and never with `--force`. A day with nothing new costs one small request. A run missed while the host was off runs once after the next start.

`setup` enables the timer while `PRIZECHECK_RIFTBOUND=on`. Production refuses that setting, so its copy of the timer stays disabled. Both hosts run systemd, dev in its Linux VM, so the same files would work on production.

**Run it now**, for example to try again after a failure:

```bash
systemctl start prizecheck-riftbound-refresh
```

**Pause it.** Set `RIFTBOUND_REFRESH=off` in the env file, then run `bash $P setup`. The setting alone already stops the next run; `setup` turns the timer off so that `check-config` passes. To resume, remove the line and run `setup` again, which starts a run soon after if one was missed. Loads by hand still work while it is paused.

**Check it:**

```bash
bash $P status
systemctl list-timers prizecheck-riftbound-refresh.timer
journalctl -u prizecheck-riftbound-refresh
```

`status` shows the last run, the last success and what the job printed about the cards.

**When a run fails**, the unit shows as failed, and `status`, `readiness` and the log of every deploy print a warning with the reason until a daily run succeeds. Once the first daily run has happened, they also warn when none has succeeded for 36 hours, whatever the cause. Nothing is mailed. After exit code 5 the new cards are in place and only [prices](#when-prices-are-not-stored) are missing. After exit code 6 the cards and prices are in place and only the [public card file](#when-the-public-card-file-is-not-written) is old. After any other failure the Catalog stays as it was: the job downloads everything first and saves it in one step. The one exception is a database connection lost, or a run stopped, just as the save ends: the new cards can then be in place, complete, although the run reports a failure. Running it again is safe.

**What counts as a success.** The daily run follows the job's own rules. These runs succeed, so they give no warning, and `status` shows the counts:

- New cards were held for review, however many. See [Cards held for review](#cards-held-for-review).
- The source stopped listing cards or a whole group. The Catalog keeps them.
- Some groups couldn't be accepted. Each keeps its old cards and prices and is named as held.
- Some prices were refused, or their finish is unknown. Each keeps its old amount, and the job prints the product ids.
- The source stopped listing some prices. Each keeps its last amount, and the job prints how many there are, with the product ids and finishes. See [Prices the source stopped listing](#prices-the-source-stopped-listing).

A download that breaks off, or one in which no group can be accepted, fails.

**When it doesn't load:**

- **A deploy is running**, or another command that takes the deploy lock, such as a backup or a restore. It skips that day. A deploy with a Riftbound migration, a restore and turning Riftbound off each stop a load that is already running, which then counts as failed.
- **Riftbound is on an older release than the newest one deployed here**, after a rollback or because the newest one didn't start. It skips every day until a deploy brings Riftbound to the newest release, because the older one would hold most cards ([why](#cards-held-for-review)). It compares with `state/history.log`, so it can't recognise an old commit that this host never deployed before. Pause the daily load before you deploy one of those.
- **A load by hand is running.** The daily run fails with "another run is loading the catalog" and changes nothing. If the load by hand succeeded, run the daily one again to clear the warning.

`riftbound_held_cards.py` can run at any time. While a load is saving its cards, a decision waits up to 10 seconds, then records nothing and asks you to try again.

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

### The Metal finish

Labels set the finish of Metal prize cards and of the serial-numbered T1 bundle cards; see [version-labels.md](../planning/riftbound/version-labels.md#labels-that-set-the-finish). After the deploy that adds this ([#1006](https://github.com/ry-cen/prizecheck/issues/1006)), run the `--force` load once. It corrects the cards that are already loaded, and copies stay where they are. The Catalog revision goes up by one. Another `--force` load then prints `unchanged`.

If you go back to an earlier release, it shows the corrected finishes and keeps them. A load there can add a Normal or Foil Edition beside a corrected one. No copy is lost. After you return to this release, run the `--force` load again. It corrects any card the earlier release added.

If a load prints `cards with more than one Edition although their labels name one finish`, it kept them all, so no copy is lost. Nothing removes the extra Edition by itself. Tell the owner which cards it names.

### Card type, domain and cost filters

The deploy that adds these filters needs no extra step. Its migration, `riftbound/007_card_facts.sql`, reads the values from the cards that are already loaded. Later loads keep them current.

If cards ever show without a type, domain or cost that they should have, run the `--force` load above. It writes the values again for every card it accepts, even when nothing else changed. A card that is held for review keeps the values it had.

### Might, rarity and rules text

The migration behind the card popup's details, `riftbound/011_card_details.sql`, fills most loaded cards. It leaves out a card that was ever held or flagged for review with another version of its record, because the stored text may not be the accepted one. Run the `--force` load above once after the deploy that adds it. Until then the popup leaves out what it doesn't know.

### Facts for the Standard check

The migration `riftbound/010_format_facts.sql` adds the facts the Standard check needs ([#959](https://github.com/ry-cen/prizecheck/issues/959)) to the cards already loaded. After that deploy, run the `--force` load once. It fills in the cards the migration had to leave out, except any that are held, that you rejected or that the source no longer lists. Those stay unknown. No card counts as held until a load has run. If the same deploy adds #945 or #947, one load does for all of them.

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

### Prices

The card load also stores each card's market price ([ADR 0030](../adr/0030-riftbound-prices-by-product-and-finish.md)). Collectors see them in the Catalog, the deck builder's Library, the card popup and Collection. After the deploy that adds prices, run the load once by hand, without `--force`. It fills them even when TCGCSV has published nothing new. Otherwise the next daily load does.

To check them, run:

```bash
bash $P riftbound-tool /app/scripts/riftbound_prices.py
```

It prints whether prices are on, how many are stored, how many have an amount and when the newest ones were published. A few cards are listed without a market price, so the two counts differ.

To turn prices off, for example because they are wrong, run it with `off`. It takes effect at the next read, and nothing restarts. The load goes on storing prices. Fix the cause, run the load with `--force`, then run it with `on`.

### Prices the source stopped listing

When the source stops listing a price, the last one stays on screen for as long as it is missing, with no age. Each load that downloads the prices reports them:

```text
riftbound-catalog: prices kept, because the source no longer lists them: 4 (products 652817 Foil, 696614 Foil, 696616 Foil, 696617 Foil)
```

A long list shows the first ten and how many more there are. A price that comes back leaves the count, and the line goes away when none are left. You don't need to do anything.

The count leaves out a price when the source may only have answered in part:

- Its group was held, is no longer listed by TCGCSV, or kept its stored prices because its answer couldn't be used. Other lines name that group.
- Its group is missing at least four stored prices, and more than a tenth of those it had. The job then prints this line instead, and the load still succeeds:

  ```text
  riftbound-catalog: group 24344 is missing 4 stored prices (products 652772 Foil, 652774 Foil, 652817 Foil, 652909 Foil). The answer may be partial, so they are kept and not counted as no longer listed
  ```

  One such day is usually a fault in the source. If the line stays for many days, the source has probably dropped those prices.

It also leaves out:

- A sealed product or a token that is gone from the source. Its price is stored, but it was never a card in the Catalog, so no collector sees it.
- A product whose finish is unknown. The line about unknown finishes already counts it.
- A card that the source lists without a market price. That price is emptied, not kept.

### When prices are not stored

The job exits 5 when the cards loaded and the prices of a whole group, or all prices, did not. The daily load then counts as failed. `status`, `readiness` and every deploy show the reason, such as:

```text
failed: exit 5, the cards loaded, but the prices of group 24344 were not stored
```

The old prices stay, the other groups' prices are stored, and each later run tries again. Look at the lines above that one, which `status` also prints:

- **"would become empty"**: more than half of a group's stored prices went missing at once. This is usually a fault in the source that a later publish repairs. If those prices are really gone, run the job once with the option it printed, then run the daily load again to clear the warning:

  ```bash
  bash $P riftbound-tool /app/scripts/riftbound_catalog_job.py --accept-missing-prices 24344
  systemctl start prizecheck-riftbound-refresh
  ```

  The option applies to every card that group lists. For a group that the load held, or that TCGCSV doesn't list, the job says so and changes nothing.

- **"no price in its answer could be read"** or **"none of them could be read"**: the source sent no prices for a group that has some, gave different ones for the same cards, or changed how it writes them. No option accepts this. Wait for the next publish. If it goes on, the loader needs a fix.
- **An error name in brackets**: the database refused the prices, or the job has a bug. Run the load again. If the connection was lost just as the prices were saved, they can be in place, complete, and that run then prints `no change`.

### When the public card file is not written

The job exits 6 when the cards and prices are in place, but `cards.json` in the [public folder](#publishing) could not be written. Signed-in pages show the new cards. Public pages keep the old file, whole. The daily load counts as failed, and `status`, `readiness` and every deploy show the reason. If the prices failed too, the job exits 5 and its last line names both.

Each later run writes the file again, also when TCGCSV has published nothing new. Look at the name in brackets, for example a full disk or a folder with another owner. `bash $P setup` puts the owner right. Then run the daily load again to clear the warning:

```bash
systemctl start prizecheck-riftbound-refresh
```

## Turn the card pictures off

Riftbound's card pictures are links to TCGplayer's own files. To stop showing them, for example after a takedown request, run:

```bash
bash $P riftbound-tool /app/scripts/riftbound_pictures.py off
```

Every card then says "Artwork unavailable" from its next load. Nothing restarts. Run it with `on` to show the pictures again, or with neither to print the current state.

This and the prices switch write the [public card file](#publishing) too. If the command says that public pages still show the old state, run it again.

## Publishing

Riftbound's public pages read a folder of their own, `/srv/prizecheck-dev/data/riftbound-public`, and never the database ([ADR 0032](../adr/0032-riftbound-publishes-to-its-own-public-folder.md)):

| File              | Holds                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `current.json`    | The Published Decks                                                                                                    |
| `cards.json`      | The card facts, prices and pictures that public pages show, and whether publishing is on                               |
| `restore-pending` | Only there while a [restore](#restore-for-real) waits for its last steps. Don't delete it: `riftbound-apply` runs them |

Publishing starts off. The nightly Riftbound dump covers it, because both files can be made again from the database.

### Install the folder

Do this once, before the first deploy of a commit that has `scripts/riftbound_public_store.py`. Until step 1 is done, that deploy is refused for both games, and the site keeps running as it is.

1. **Copy the host files** from the commit you will deploy ([Updating the host files](../deployment-dev.md#updating-the-host-files)). `prizecheck-deploy.sh` and `compose.riftbound.yml` changed.

   Check: `bash $P check-config` says that the public folder is missing and names `setup`. Go straight on to step 2. In between, a deploy and Riftbound's own commands are refused, while `backup` and `rollback` work.

   Undo: copy the same two files back from the commit that `bash $P status` shows as current. If step 3 is already done, run `bash $P rollback` first, so that the current release is the one from before the folder. The release from step 3 doesn't match the older host files.

2. **Make the folder:**

   ```bash
   bash $P setup
   ```

   Check: `bash $P check-config` ends with `Configuration OK (dev)`, and `ls -ldn /srv/prizecheck-dev/data/riftbound-public` shows `drwx------` and the owner `10001`.

   Undo: undo step 1, then `rmdir /srv/prizecheck-dev/data/riftbound-public`. After step 3 or 4 the folder holds files, so `rmdir` fails. Leave the folder and its files in place: the release from before it doesn't use them.

3. **Run Deploy dev.**

   Check: `bash $P status` shows the commit as Riftbound's last good release. The deploy log says that `current.json` is missing. That is right: no deploy makes that file, because an empty one would hide a lost one.

   Undo: `bash $P rollback`. The release before runs with the new host files and the new folder.

4. **Write the public files:**

   ```bash
   bash $P riftbound-tool /app/scripts/riftbound_public_store.py rebuild
   ```

   Check: the command says that both files are written, and this prints `off`:

   ```bash
   bash $P riftbound-tool /app/scripts/riftbound_publishing.py
   ```

   Undo: nothing to undo while publishing is off.

### Turn publishing on or off

```bash
bash $P riftbound-tool /app/scripts/riftbound_publishing.py on
bash $P riftbound-tool /app/scripts/riftbound_publishing.py off
```

Off takes effect at the next request: every public Riftbound page is unavailable. Nothing restarts and nothing is deleted. Turning it on again brings every link back.

If `off` says that public pages are STILL ON, the file could not be written. Run it again. If it fails again, [turn Riftbound off](#turn-it-off).

`on` is refused while a restore waits for its last steps, and while `current.json` is missing or can't be read. The message says which.

### If Riot revokes a key or refuses permission

1. Turn publishing off at once:

   ```bash
   bash $P riftbound-tool /app/scripts/riftbound_publishing.py off
   ```

2. Decide at once whether to [turn Riftbound off on the host](#turn-it-off) as well. Riot's [legal page](https://www.riotgames.com/en/legal) says: "If we revoke your API key for any reason, you must immediately shut down your Project." That covers the whole project, not only publishing. This is the owner's decision.

### When a public file is lost or damaged

`cards.json` needs no care. Each card load, each of the pictures, prices and publishing switches, and each start of Riftbound by the deploy script writes it again.

For `current.json`, run:

```bash
bash $P riftbound-tool /app/scripts/riftbound_public_store.py rebuild
bash $P riftbound-apply
```

`rebuild` writes every Published Deck again from the database, without the revoked ones. It is refused while a restore waits for its last steps. `riftbound-apply` starts Riftbound if it was stopped.

With publishing off, a deploy says that the file is missing and goes on. With publishing on, a lost public file stops Riftbound at the next deploy, `riftbound-apply` or rollback, so that nobody takes an empty Discover for the real one. Pokémon keeps serving. The two commands above bring Riftbound back.

## Check it

`bash $P status` prints Riftbound's release and the last [daily card load](#the-daily-card-load). From a checkout on any tailnet machine, check the site itself:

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

Run the same command without `--drill`. A backup can be older than a link that a collector took down since, so the public file decides what stays public. If `current.json` is missing or damaged and the live database still works, [write it again](#when-a-public-file-is-lost-or-damaged) before you restore. The command:

1. checks the dump, then stops Riftbound;
2. finishes the take-downs (a revoke or a Make Unlisted) that the live database has saved but the public file doesn't have yet;
3. leaves the marker `restore-pending` in the public folder, then swaps the databases;
4. applies any newer migrations and runs the last steps: it turns publishing off, corrects the restored database from `current.json`, writes both public files and removes the marker;
5. starts Riftbound.

It prints how many Published Decks it revoked, updated, removed and kept. A Deck that was first published after the backup is gone. Check the counts, then [turn publishing on](#turn-publishing-on-or-off).

**When it doesn't finish.** Read the message first. Whatever stopped it, running the command it names is safe.

- **"The dump was not restored; the live database is unchanged"**: a take-down could not be finished. If the log says that `current.json` can't be read, [write it again](#when-a-public-file-is-lost-or-damaged) and restore again. If it is the live database that can't be read, nothing can finish them. Move the public file away and restore again:

  ```bash
  mv /srv/prizecheck-dev/data/riftbound-public/current.json /srv/prizecheck-dev/backups/riftbound/current.json.old
  ```

  The restore then treats the public file as lost, as below.

- **"Release … can't finish the take-downs saved in the live database"**: the current release is older than publishing. Deploy one that has `scripts/riftbound_public_store.py`, then restore again.
- **"Could not swap the databases; the live database is unchanged"**: Riftbound runs again on the live database. Restore again.
- **"Could not find out whether the databases were swapped"**: Riftbound stays stopped. When PostgreSQL answers again, run `bash $P riftbound-apply`. It is safe whichever database is live, and it leaves publishing off. If a database with the dated name from the message exists, the dump is the live one.
- **"The restore's last steps failed"**: the dump is in place, and Riftbound stays stopped through every deploy and `riftbound-apply` until the steps pass. `status` says so too. Fix what the log names, then run `bash $P riftbound-apply`. If it says that `current.json` can't be read, move that file away as above first.
- **"a database restore's last steps still wait for a release that has them"**: an older release is running, which can't publish. The next newer release runs the steps when it starts. Until then publishing can't be turned on.

**If the public file was lost as well**, nothing records what collectors changed after the backup. The command says so and names the backup's time. A link that was revoked since then may be back in the store, so publishing stays off until the owner decides.

The database the restore replaced stays under a dated name, which the command prints. When you no longer need it, drop it from `bash $P psql`, or from `bash $P compose exec db psql -U prizecheck -d postgres` on a host without a clone.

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

The database, its dumps and the public folder stay.

## Turn it on again

1. Set `PRIZECHECK_RIFTBOUND=on`.
2. Run these commands. A clone or a `db-restore` that ran while Riftbound was off made a database that Riftbound's role can reach. Riftbound does not start until `riftbound-provision --apply` has closed that database.

   ```bash
   bash $P setup
   bash $P riftbound-provision --apply
   bash $P riftbound-apply
   ```
