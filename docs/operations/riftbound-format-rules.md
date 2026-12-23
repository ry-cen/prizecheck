# Keep Riftbound's Standard rules up to date

The deck builder checks a Riftbound Deck against Standard with two files in `api/app/games/riftbound/formats/rules/`:

- `standard.toml` holds the legal sets, the bans and the deck sizes.
- `reviewed_facts.toml` holds card facts that the owner corrected, because the card source has them wrong or leaves them out.

Both change by commit. Nothing reads Riot's site for you, so someone has to look when a trigger below comes up. [ADR 0029](../adr/0029-riftbound-standard-is-its-own.md) has the decisions, and the [spec](../planning/riftbound-deck-formats/spec.md) has each rule with its source.

Two terms matter here. A card's **`identity_key`** is its name as the Catalog stores it, in lower case. A **held** card is one that the card load wasn't sure of and kept for the owner to decide.

## When to look

| Trigger            | When                                                                                                                                    | Follow                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Ban announcement   | In 2027, the Friday two weeks before each Continental and the Friday two weeks after. Past notice was 1 to 10 days                      | [A ban list change](#a-ban-list-change)                                         |
| Set release        | Legacy 2027-01-29, Proving Grounds 2nd Edition 2027-02-19, The Reckoning 2027-04-30, then one set each in the third and fourth quarters | [A set release](#a-set-release)                                                 |
| Rotation           | Riot plans the first one in 2028                                                                                                        | [A rotation](#a-rotation)                                                       |
| A card facts error | Someone reports a wrong result, or the audit lists a card                                                                               | [A card that reads as unknown or wrong](#a-card-that-reads-as-unknown-or-wrong) |

These dates were read on 2026-12-22. Riot had not published the 2027 Continental dates on the pages below. Update this table when they change.

## Where the official information is

Riot Games publishes the rules. Use only its own pages:

- The [Rules Hub](https://playriftbound.com/en-us/rules-hub/) has the current legal sets, bans and rotation plans under **Constructed Format Legality**. It also links the Core Rules and the Tournament Rules. Open those PDFs from here, because their addresses change with each edition.
- The [announcements](https://playriftbound.com/en-us/news/announcements/) have the date each ban starts.
- The [card gallery](https://playriftbound.com/en-us/card-gallery/) has the picture of each card.

Leave out what applies only to 2v2 or to one region. The Rules Hub lists 2v2 apart, under **2v2 Constructed Legality**. Announcements put regional lists under a heading such as **Region Specific Bans**.

If the Rules Hub and the Tournament Rules disagree, stop and ask the owner. On 2026-12-22 they disagreed about rotation in 2027, and the rules file follows the Rules Hub.

## Get ready

Run every command from the root of your own worktree, on a branch from the `dev` tip.

1. Install the dependencies as in [local testing](../agents/local-testing.md#dependencies-in-a-new-worktree). Its commands go through `local_admission.py`, which needs Linux. On macOS, run these instead. macOS's own `python3` is 3.9 and `.venv` needs 3.11 or later, so uv makes `.venv`:

   ```bash
   HUSKY=0 npm ci
   uv venv --python 3.14 .venv
   uv pip install --python .venv/bin/python -r api/requirements.txt
   python3 scripts/local_test_db.py hooks
   ```

2. Load the real cards into a local throwaway database. It takes under a minute and needs Docker or a local PostgreSQL 16. `rb` runs a command against that database. Define it again in each new shell. The first command starts the server, and lets Docker fetch the PostgreSQL image if it is missing.

   ```bash
   python3 scripts/local_test_db.py start --allow-pull
   rb() { python3 scripts/local_test_db.py run --local -- bash -c 'export RIFTBOUND_DATABASE_URL="${TEST_ADMIN_DATABASE_URL%/*}/riftbound_rules"; exec "$@"' _ "$@"; }
   rb .venv/bin/python -c 'import os, psycopg; psycopg.connect(os.environ["TEST_ADMIN_DATABASE_URL"], autocommit=True).execute("CREATE DATABASE riftbound_rules")'
   rb .venv/bin/python scripts/migrate_riftbound.py
   export SCANNER_INDEX_CONTACT=<an address where TCGCSV can reach the owner>
   rb .venv/bin/python scripts/riftbound_catalog_job.py
   ```

   The last command prints how many cards it accepted and held. On 2026-12-22 that was 1700 and 83.

   A Docker server keeps nothing when it stops. Run this step again after a stop.

   The local Catalog is close to the dev site's, but not the same. It has none of the owner's decisions about held cards, and none of the cards that an earlier load accepted and a later one held.

3. When you finish, remove the database:

   ```bash
   python3 scripts/local_test_db.py destroy
   ```

## A ban list change

1. Read the announcement and the Rules Hub. Note each card's name as the Rules Hub spells it, and the date the change starts.
2. Find each card's `identity_key`. Search for part of the name, without an apostrophe, because Riot's are curly and the Catalog's are straight:

   ```bash
   rb .venv/bin/python -c 'import os, sys, psycopg; [print(*row, sep=" | ") for row in psycopg.connect(os.environ["RIFTBOUND_DATABASE_URL"]).execute("SELECT identity_key, display_name FROM catalog_identity WHERE identity_key LIKE %s ORDER BY 1", ("%" + sys.argv[1].lower() + "%",))]' "dreaming tree"
   ```

   It prints `the dreaming tree | The Dreaming Tree`. If it prints nothing, every version of the card may be held. See [A card that reads as unknown or wrong](#a-card-that-reads-as-unknown-or-wrong).

3. Edit `standard.toml`:
   - To ban a card, add an entry at the end of the file. `name` is the Rules Hub's spelling, and `banned_from` is the first banned day.

     ```toml
     [[bans]]
     name = "Dreaming Tree"
     identity_key = "the dreaming tree"
     banned_from = 2026-03-31
     source = "https://playriftbound.com/en-us/news/announcements/announcing-riftbounds-first-bans/"
     ```

   - To lift a ban, add `lifted_on` to its entry. It is the first day the card is legal again. Keep the entry, so that a check for an earlier date stays right.
   - The file can't hold a second ban of a card whose first ban was lifted. If that happens, stop and tell the owner. It needs a code change.

4. Follow [Raise the revision and update the tests](#raise-the-revision-and-update-the-tests).
5. Follow [Check, merge and deploy](#check-merge-and-deploy). A future date takes effect on its own day, so deploy as soon as you can.

## A set release

Do steps 1 to 5 when the Tournament Rules list the set as legal, which can be before its release. Do steps 6 to 8 on or after release day.

1. Read the list of legal sets in the Tournament Rules, section 601.3.c, and on the Rules Hub. Add a set only when the Tournament Rules list it. Until then its cards read as unknown, which is right.
2. Find the set's ID in the card source:

   ```bash
   curl -s -A "Mozilla/5.0" https://tcgcsv.com/tcgplayer/89/groups | python3 -c 'import json, sys; [print(g["groupId"], g["abbreviation"], g["name"], g["publishedOn"][:10], sep=" | ") for g in json.load(sys.stdin)["results"]]'
   ```

3. Add the set to `standard.toml`, after the last `[[sets]]` entry. `legal_from` is the first day its cards are legal. This is Radiance's entry:

   ```toml
   [[sets]]
   id = "24819"
   code = "RAD"
   name = "Radiance"
   legal_from = 2026-11-23
   ```

   Radiance's date is the day the rules start, because the set was already legal then. For a new set, use the date from the Tournament Rules. The first new set also makes the comment above the `[[sets]]` entries wrong, so correct it.

   Before `legal_from`, a card that is only in this set checks as Not legal.

4. Follow [Raise the revision and update the tests](#raise-the-revision-and-update-the-tests). Read the Rules Hub's ban list again too, because bans can come with a set.
5. Follow [Check, merge and deploy](#check-merge-and-deploy).
6. Once the source has the cards, [load them on the dev site](riftbound-dev-enablement.md#load-the-cards). The load is run by hand.
7. Run the audit on the dev site and read [what it prints](#what-the-audit-prints). A new set brings held cards and missing facts. The owner [settles the held cards](riftbound-dev-enablement.md#settle-a-held-card). Add [reviewed facts](#add-a-reviewed-fact) for the missing ones.
8. Check that Decklist Import knows the set's printed code. The codes are rows in `catalog_set_code`, which a migration adds. Legacy has one. The Reckoning doesn't, and it needs a change of its own.

Bundles, promos and judge cards have sets of their own. Don't add those to the rules. A promo is legal because its name is also in a legal set.

## A rotation

1. Read the Rules Hub and the Tournament Rules, sections 601.3.b and 601.3.c. Both must name the sets that leave and the day.
2. Add `rotates_on` to each set that leaves. It is the first day the set is no longer legal:

   ```toml
   [[sets]]
   id = "24344"
   code = "OGN"
   name = "Origins"
   legal_from = 2026-11-23
   rotates_on = 2028-01-14
   ```

   That date is made up. Keep the entry, and don't change `legal_from` or `covers_from`.

3. Follow [Raise the revision and update the tests](#raise-the-revision-and-update-the-tests).
4. Follow [Check, merge and deploy](#check-merge-and-deploy).
5. Before the rotation day, ask the owner to settle the held cards. A card stays legal if another version of it, with an ordinary number, is in a set that stays. If that version is held, the card reads as unknown from the rotation day.

**Before the first real rotation, tell the owner about promos.** A card from a set that left reads as unknown, not as Not legal, if it also has a promo version with an ordinary number. The promo sets aren't in the rules, so the check can't settle it. In a dry run on 2026-12-22 that took out Origins, 53 cards went from legal to unknown, 43 of them with such a promo. That needs a decision and probably a code change.

## Raise the revision and update the tests

Do this for every change to `standard.toml`. A change to `reviewed_facts.toml` doesn't need it.

1. In `standard.toml`, raise `revision` by 1 and set `published` to today.
2. Get the file's new checksum:

   ```bash
   shasum -a 256 api/app/games/riftbound/formats/rules/standard.toml
   ```

3. In `api/tests/test_riftbound_format_rules.py`, put the new revision and checksum in `PINNED_RULES`. Any later edit to `standard.toml`, even to a comment, needs a new checksum.
4. Update the tests that repeat what the rules say. Take the expected values from the announcement, not from your edit.

   In `api/tests/test_riftbound_format_rules.py`:

   - `test_standard_has_the_approved_sizes_limits_and_dates` has the `published` date.
   - `test_the_loader_stops_on_a_bad_key_date_or_duplicate` quotes `revision = 1` and `published = 2026-12-22` from the file. Change both to the new values wherever they are the text to find. Each replacement line must still have its one mistake.
   - For a ban, `test_standard_bans_the_approved_15_cards_and_7_battlefields` has the bans by date, their number, which are lifted, and each name that differs from its `identity_key`, such as Dreaming Tree.
   - For a set release or a rotation, `test_standard_lists_the_six_legal_sets` has the sets with both dates.

   These changes are needed only in some cases:

   - **The first ban with a future date.** `test_every_listed_ban_makes_a_deck_not_legal` in `api/tests/test_riftbound_format_evaluator.py` checks every ban on 2026-12-22, so a later ban fails it. Read `day` first, then pass `on=max(day, RULES.covers_from)` to `check`.
   - **Legacy.** Tests use its ID, `24832`, as a set that the rules don't list. Set `UNLISTED` in `api/tests/test_riftbound_format_evaluator.py` to `"99999"`. In `api/tests/test_riftbound_format_catalog.py`, change each `24832` to `99999`.
   - **Lifting the ban on Called Shot.** First use another banned card in `api/tests/test_riftbound_deck_format_checks.py`. Its tests check the Deck for today, so they start to fail on the `lifted_on` day.
   - **Lifting the ban on Scrapheap, or rotating Radiance.** The loader test finds their entries by exact text. Use another entry for `SCRAPHEAP` or `RADIANCE` there, and change the index and the name in the expected messages.
   - **Rotating Radiance.** Also use a set that stays legal in place of `RADIANCE` in `api/tests/test_riftbound_deck_format_checks.py`. Its tests check the Deck for today, so they start to fail on the `rotates_on` day. If that day is 2028-01-14 or earlier, do the same in the rotation tests in `api/tests/test_riftbound_format_evaluator.py` and `api/tests/test_riftbound_format_catalog.py`.

   For every new set, also raise the count in `Sets in the rules that the Catalog doesn't have` in `api/tests/test_riftbound_format_catalog.py`.

## Check, merge and deploy

1. Run the tests that need no database:

   ```bash
   PYTHONPATH=api .venv/bin/pytest -q api/tests/test_riftbound_format_rules.py api/tests/test_riftbound_reviewed_facts.py api/tests/test_riftbound_format_evaluator.py
   ```

2. Run the audit on the local Catalog:

   ```bash
   rb .venv/bin/python scripts/riftbound_format_audit.py; echo "exit $?"
   ```

3. Run the tests that need a database, then the repository's checks:

   ```bash
   python3 scripts/local_test_db.py run --local -- npm run verify -- --suite api --pytest-workers 1 -- api/tests/test_riftbound_format_catalog.py api/tests/test_riftbound_deck_format_checks.py
   npm run check
   npm run guardrails
   ```

   The first command prints no test count. Exit code 0 means that all the tests passed. The count is on the `pytest total` line of `verification.log`, in the artifacts folder that the command names.

   On macOS the command can exit 1 after every test passed. It then prints `CLEANUP FAILED: processes the gate started were still running`, or a `PermissionError` from `os.killpg`. If `pytest total` shows no failures and no errors, report "tests passed, harness cleanup failed", not a clean pass.

4. Open a pull request to `dev`, as in [CLAUDE.md](../../CLAUDE.md). Link the announcement. A reviewer compares each name and date with Riot's page. The owner approves the merge.
5. The owner runs **Deploy dev**, as in [the dev deployment guide](../deployment-dev.md). A merge to `dev` deploys nothing. The rules need no migration and no card load.
6. On the dev host, as root, confirm the release and run the audit there:

   ```bash
   P=/srv/prizecheck-dev/bin/prizecheck-deploy.sh
   bash $P status
   bash $P riftbound-tool /app/scripts/riftbound_format_audit.py
   ```

   `status` prints Riftbound's release, and the audit's first line prints the revision you set.

**Production doesn't run Riftbound.** Its deploy script refuses the setting that turns Riftbound on. Your change goes to `main` with the next release and has no effect there.

## Undo a change

- **Not merged yet.** Edit the branch.
- **Merged.** Commit the correction as a new change, with a new revision. Don't lower the revision.
- **The dev site is broken.** The owner runs **Deploy dev** with the operation `rollback`. It returns the whole app to the previous release, so it takes back everything else in that deploy too. The rules need no database step.

## What the audit prints

The audit compares the rules and the reviewed facts with the Catalog, and it changes nothing. It prints `none` for a list with nothing in it.

| Line                                                   | What it means                                                                                                    | What to do                                                                                                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `Names in the rules with no card in the Catalog`       | A ban's `identity_key` matches no card, so the ban does nothing                                                  | Correct the key. If it is right, every version is probably held                                                                        |
| `Sets in the rules that the Catalog doesn't have`      | The set's ID is wrong, or its cards aren't loaded yet                                                            | Correct the ID, or load the cards once the source has them                                                                             |
| `Sets in the Catalog that the rules don't list`        | Their cards are legal only through a version in a listed set                                                     | Nothing for bundles, promos and judge cards. On 2026-12-22 there were five. For a new main set, follow [A set release](#a-set-release) |
| `Cards held for review in every version`               | The Catalog shows the card, but a load now holds all of it, so it reads as unknown                               | [Settle the held cards](riftbound-dev-enablement.md#settle-a-held-card)                                                                |
| `Cards with reviewed facts that aren't in the Catalog` | The correction has no card to correct, usually because the card is held                                          | Settle the held card. If it isn't held, correct the key                                                                                |
| `Cards missing a fact the check needs`                 | The card reads as unknown where the named fact matters. `(waiting for the owner's review)` marks a proposed fact | See [A card that reads as unknown or wrong](#a-card-that-reads-as-unknown-or-wrong)                                                    |

The exit code is about the first two lines only:

- `0`: every name and set in the rules is in the Catalog. Read the other lines anyway.
- `1`: the database is not set or can't be read.
- `2`: a name or a set in the rules isn't in the Catalog. After you add a set early, 2 is expected until its cards are loaded.
- `3`: the Catalog has no cards. Load them first.

The audit doesn't list a card that is missing from the Catalog because every version is held, unless a rule or a reviewed fact names it. The held-cards command lists it. The audit also doesn't list a card that reads as unknown because its set rotated.

## Check the answer on a date

Before you merge, ask the rules file about a ban's `identity_key` or a set's ID. Name the day before the change and the day itself:

```bash
PYTHONPATH=api .venv/bin/python -c '
import sys
from datetime import date
from app.games.riftbound.formats.format_rules import format_rules
rules, key = format_rules("standard"), sys.argv[1]
for day in map(date.fromisoformat, sys.argv[2:]):
    if key in rules.bans:
        print(day, "banned" if rules.bans[key].in_force(day) else "not banned")
    else:
        print(day, "set legal" if rules.sets[key].legal_on(day) else "set not legal")
' "the dreaming tree" 2026-03-30 2026-03-31
```

It prints `2026-03-30 not banned` and `2026-03-31 banned`.

After the deploy, ask the dev site about a real Deck:

1. Sign in, and open a Deck that has the card. The Deck's ID is the `deck=` value in the page's address.
2. In the same browser, open this address with the day before the change, then with the day itself:

   ```text
   https://prizecheck-dev.tail791645.ts.net/api/riftbound/decks/<Deck ID>/format-checks?as_of=2026-11-23
   ```

   On a banned day, `issues` has `Banned in Standard since` with the date. The check starts on 2026-11-23 and answers `unknown` for any earlier day.

A day starts at midnight UTC, which is the evening before in the Americas.

## A card that reads as unknown or wrong

Run the audit and find the card's line.

- **`a normal number in a set the rules list`.** The Catalog has only unusual versions, such as one numbered above its set's size. The ordinary versions are probably held. List them by name on the dev host, with `P` as [above](#check-merge-and-deploy):

  ```bash
  bash $P riftbound-tool /app/scripts/riftbound_held_cards.py list | grep -i "irelia, fervent"
  ```

  The owner then [settles them](riftbound-dev-enablement.md#settle-a-held-card), and the next card load brings them in. A reviewed fact can't fix this, because it doesn't hold a number.

- **The card isn't in the audit, or not in the Catalog at all.** Every version may be held. Look for it with the same command.
- **Any other fact, or a wrong one.** [Add a reviewed fact](#add-a-reviewed-fact).

On 2026-12-22 there were two examples, both waiting for the owner:

- **Irelia, Fervent.** Its four Spiritforged versions are held. The Catalog has only 174/166 from Vendetta, which is numbered above the set's size, so the card reads as unknown.
- **Kai'Sa, Survivor.** Its two Origins versions, 039/298 and 039a/298, are held, and so is SP1/006 from Vendetta. In a Catalog loaded from nothing, the card is missing, and the audit doesn't list it. A Catalog that accepted SP1/006 in an earlier load still has it, and it reads as unknown.

### Add a reviewed fact

1. Get the picture of the card from Riot's gallery. This prints each version's number, name and picture:

   ```bash
   curl -s -A "Mozilla/5.0" https://playriftbound.com/en-us/card-gallery/ | python3 -c '
   import json, re, sys
   def cards(node):
       if isinstance(node, dict) and "publicCode" in node and "cardImage" in node:
           yield node
       for child in node.values() if isinstance(node, dict) else node if isinstance(node, list) else ():
           yield from cards(child)
   page = json.loads(re.search(r"<script id=\"__NEXT_DATA__\"[^>]*>(.*?)</script>", sys.stdin.read(), re.S)[1])
   for card in cards(page):
       name = ", ".join(filter(None, (card["name"], card.get("subtitle"))))
       if sys.argv[1].lower() in name.lower():
           print(card["publicCode"], name, card["cardImage"]["url"].split("?")[0], sep=" | ")
   ' "serrated dirk"
   ```

2. Open the picture and read the fact from the card. Don't copy the gallery's own fields. They have errors too.
3. Add an entry to `reviewed_facts.toml` with the fact as `proposed`:

   ```toml
   [[cards]]  # SFD-009/221
   identity_key = "serrated dirk"
   evidence = "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/9498c8146745124fc45a7b55184854a9c9da21f5-744x1039.png"
   proposed = { domains = ["Fury"] }
   ```

   The facts are `card_types`, `domains`, `tags` and `unique`. The comment at the top of the file explains them. If the card has an entry already, add to that entry.

   A proposed fact reads as unknown, even where the source had a value. Get it approved before you merge.

4. Send the owner the picture and the fact. Only the owner approves. After that, rename `proposed` to `facts` and add `reviewed_on` with the day of approval.
5. Run the three test commands and the audit under [Check, merge and deploy](#check-merge-and-deploy), and continue there. The card must be gone from `Cards missing a fact the check needs`. The fact counts from the deploy, without a card load.
