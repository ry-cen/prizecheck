"""The one shared allocation of owned copies to Deck List lines (decklist import #208; spec "Allocation and Edition
choice" and "The Want List").

``allocate`` answers, for every Deck List line naming one of the given Card Editions, how many copies the line counts
as owned under the account's Want List counting setting, and so how many it still needs from outside the Collection.
``deck_lines`` applies it to one Deck. Every figure that follows the setting reads it: the Deck detail's ``to_get``, the
cost to complete (and through it each Decks index row) and Buy missing (the Mass Entry ``not_owned`` scope). Gather
does not: the Pick List and the Deck detail's ownership split stay ``deck_ownership.read_ownership``.

Counting is per Card Edition: a Deck List line names one Edition and a Holding holds one, so no copy is shared between
Editions. For one Edition:

- a Deck's **own** copies are the copies it holds, up to its line's quantity;
- the **Spare Copies** are every other copy: loose copies outside every Deck, plus every Deck's copies beyond its own
  line (all of a Deck's copies when it has no line for the Edition);
- **Every Deck built at once** (``all_at_once``): each Deck counts its own copies, then the Spare Copies go to the Decks
  still short, oldest first (``location.created_at``, the Deck id breaking ties), each Spare Copy counted once. Copies
  another Deck holds for its own line never count for a different Deck.
- **One Deck at a time** (``one_at_a_time``): each Deck counts its own copies, then every copy outside it: Spare Copies
  first, then the copies other Decks hold for their own lines. A line's need is then exactly
  ``read_ownership``'s ``not_owned``, the deck builder's figure before #208.

The caller holds the owner row lock (``location_tree.owner_and_rows``), which every Holding, Deck List and settings
writer takes, and passes the setting it read under that lock (``account_settings.read_settings``), so the setting, the Holdings
and the Deck Lists belong to one committed state. Nothing here is stored or cached: the setting moves neither the
inventory revision nor any Deck List revision, so a figure that depends on it is never reused on those revisions alone.

The reads are three range reads paired in memory, never a join (see ``deck_ownership.read_ownership``): the owner's
Holdings of the given Editions (``holding_owner_edition_location``), the owner's Deck List lines naming them, and the
creation times of the Decks those lines belong to. The work grows with the given Editions' Holdings and the owner's Deck
List lines, never with the rest of the Collection.

``allocate`` is two steps (trading #265): ``read_allocation_rows`` makes those reads and the Loan and Borrowed Copy
reads below for one owner, into an ``AllocationRows``, and ``allocate_rows`` counts from the rows alone, with no I/O.
Nothing in this module reads several owners at once.

**The Spare Copy rule** is ``spare_rule``, the one place it is written (social network #245, spec "The Spare Copy rule
moves into one function"). ``allocate``, ``available_to``, ``deck_ownership`` (Surplus and the competition warning),
``swap_hints`` and ``deck_pick_list`` all read it, and every "copies in the Deck" figure (the Deck detail, its Deck List
lines and the Decks index) reads its ``held_for_line``. It takes the copies reserved for open Loans
(``social.counts.reserved_counts``), which come out of the Spare Copies first and then out of copies a Deck holds for
its own line; those stay in the Deck and keep counting for it until handover. Which copies are the reserved ones is
the Loan Pick List's choice (``social.counts.reserved_picks``): the rule places the reserved count at the picked
Locations first (``reserved_beyond`` and ``reserved_own``), so the copies offered elsewhere are never the ones a lender
is about to hand over. The counts never depend on the picks, which may be out of date; only the places do.

**Borrowed Copies** (social network #254, ``borrowed_copies``) are a Friend's copies in one of the owner's Decks. They
are never in ``holding``, so the Spare Copy rule never sees them: they are never spare and never offered. A line counts
the Borrowed Copies in its own Deck after the Deck's own copies (``LineCount.borrowed``), and no other Deck counts them.

The Want List (#209, ``want_list``) passes every Edition the owner's Decks list and reads each line with where its
counted copies are: ``spare`` is a count only ("1 spare"), and under One Deck at a time ``from_decks`` names the other
Decks whose own copies the line counts ("1 in Gardevoir ex"). ``Allocation.owned`` is every copy of an Edition, for
"Your 4 are counted for other Decks". Its sections come in ``deck_order``, the order Spare Copies go in.

``available_to`` (the import's owned copies, #214; Replace's step 1, #215; the Swap hint, #211) answers which copies of
each given Edition the counting setting makes available to one Deck, or to a new Deck counted as the newest, and where
they are. It runs ``allocate`` and hands Spare Copies out with the same rule (``_hand_out``):

- **Every Deck built at once:** the asking Deck's own copies, then the Spare Copies left after the Decks older than it
  have counted theirs. A new Deck is the newest, so it gets the Spare Copies no Deck counts. For Replace, the asking
  Deck's copies (all of them, not only those its current line covers) come out of the pool before the walk, and its
  current lines take no part in it: the new list replaces them.
- **One Deck at a time:** the asking Deck's own copies, then every copy outside it: Spare Copies first, then the copies
  other Decks hold for their own lines, oldest Deck first.

Which Spare Copies are the available ones is a choice the counts don't make; ``available_to`` makes it once: the asking
Deck uses loose copies first (Locations that aren't Decks, by name, then id), then other Decks' copies beyond their own
lines (by Deck name, then id), each less the copies reserved there (``reserved_beyond``). The older Decks' counted Spare
Copies are the rest. Under One Deck at a time another Deck's own copies are offered less those reserved
(``reserved_own``). The Want List shows a Spare Copy as a count only, so it never contradicts these places.
"""
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from ..inventory.borrowed_copies import borrowed_in
from ..inventory.allocation import (
    EditionCopies, _place, held_for_line, spare_rule, LineCount, Allocation, AllocationRows,
    oldest_first, _hand_out, allocate_rows, WantListCounting,
)
from ..social import counts


def deck_order(conn, user_id: str) -> dict[UUID, int]:
    """Every Deck of the owner, oldest first, those with an empty Deck List included, with its Deck List revision. The
    caller holds the owner row lock."""
    decks = {row['id']: row for row in conn.execute("""SELECT l.id,l.created_at,d.revision FROM location l
        LEFT JOIN deck_list d ON d.owner_id=l.owner_id AND d.deck_id=l.id WHERE l.owner_id=%s AND l.kind='deck'""", (user_id,))}
    return {deck: decks[deck]['revision'] for deck in oldest_first({deck: row['created_at'] for deck, row in decks.items()})}


def read_allocation_rows(conn, user_id: str, editions: Iterable[UUID]) -> AllocationRows:
    """Everything ``allocate_rows`` reads for the owner's Deck List lines naming one of ``editions``: the reads
    of ``allocate``. The caller holds the owner row lock. With no Editions it reads nothing."""
    wanted = sorted(set(editions))
    if not wanted:
        return AllocationRows()
    holdings = tuple((row['location_id'], row['edition_id'], row['quantity']) for row in conn.execute(
        'SELECT location_id,edition_id,quantity FROM holding WHERE owner_id=%s AND edition_id=ANY(%s)',
        (user_id, wanted)))
    lines = tuple((row['deck_id'], row['edition_id'], row['quantity']) for row in conn.execute(
        'SELECT deck_id,edition_id,quantity FROM deck_list_line WHERE owner_id=%s AND edition_id=ANY(%s)',
        (user_id, wanted)).fetchall())
    decks = sorted({deck for deck, _, _ in lines})
    created = {row['id']: row['created_at'] for row in conn.execute(
        'SELECT id,created_at FROM location WHERE owner_id=%s AND id=ANY(%s)', (user_id, decks))} if decks else {}
    reserved = counts.reserved_counts(conn, user_id, wanted)
    picked = counts.reserved_picks(conn, user_id, list(reserved)) if reserved else {}
    # Lent copies count for Deck List lines only.
    lent = counts.lent_counts(conn, user_id, wanted) if lines else {}
    lent_at = counts.lent_picks(conn, user_id, list(lent)) if lent else {}
    # Borrowed Copies count for the Deck they are in only, after its own copies (#254).
    borrowed = borrowed_in(conn, user_id, decks, wanted)
    return AllocationRows(holdings=holdings, lines=lines, deck_created=created, reserved=reserved, picked=picked,
                          lent=lent, lent_at=lent_at, borrowed=borrowed)


def allocate(conn, user_id: str, editions: Iterable[UUID], counting: WantListCounting) -> Allocation:
    """Count every Deck List line of the owner that names one of ``editions``: ``allocate_rows`` over
    ``read_allocation_rows``. The caller holds the owner row lock."""
    wanted = sorted(set(editions))
    return allocate_rows(read_allocation_rows(conn, user_id, wanted), wanted, counting)


def deck_lines(conn, user_id: str, deck_id: UUID, counting: WantListCounting) -> dict[UUID, LineCount]:
    """Every Deck List line of one Deck, by Edition in the Deck List's order (#880). Only the lines the Deck is short of are allocated:
    a line the Deck's own copies and Borrowed Copies cover needs nothing whatever the setting. The caller holds the
    owner row lock."""
    held = {row['edition_id']: row['quantity'] for row in conn.execute(
        'SELECT edition_id,quantity FROM holding WHERE owner_id=%s AND location_id=%s', (user_id, deck_id))}
    borrowed = {edition: copies for (_, edition), copies in borrowed_in(conn, user_id, [deck_id]).items()}
    rows = conn.execute('SELECT edition_id,quantity FROM deck_list_line WHERE owner_id=%s AND deck_id=%s '
                        'ORDER BY position', (user_id, deck_id)).fetchall()
    short = [row['edition_id'] for row in rows
             if row['quantity'] > held.get(row['edition_id'], 0) + borrowed.get(row['edition_id'], 0)]
    allocation = allocate(conn, user_id, short, counting)

    def covered(row) -> LineCount:
        own = min(row['quantity'], held.get(row['edition_id'], 0))
        return LineCount(deck_id=deck_id, edition_id=row['edition_id'], quantity=row['quantity'], held=own,
                         spare=0, other_decks=0, borrowed=row['quantity'] - own)

    return {row['edition_id']: allocation.lines.get((deck_id, row['edition_id'])) or covered(row) for row in rows}


@dataclass(frozen=True)
class Kept:
    """Copies of an Edition another Deck keeps, so the asking Deck can't use them (Every Deck built at once only)."""
    deck_id: UUID
    copies: int
    counted: bool   # False: the Deck holds them for its own line. True: Spare Copies that older Deck counts.


@dataclass(frozen=True)
class Available:
    """The copies of one Edition the counting setting makes available to the asking Deck."""
    edition_id: UUID
    in_deck: int    # Copies the asking Deck holds (Replace); 0 for a new Deck.
    # Copies available outside the asking Deck: (Location id, copies), in the order they are used (the module's
    # docstring). Under One Deck at a time other Decks' own copies come last, oldest Deck first.
    elsewhere: tuple[tuple[UUID, int], ...]
    kept: tuple[Kept, ...]   # Copies other Decks keep, oldest Deck first; empty under One Deck at a time.


@dataclass(frozen=True)
class Place:
    name: str
    deck: bool      # The Location is a Deck.


@dataclass(frozen=True)
class Availability:
    counting: WantListCounting
    # Every given Edition the owner holds a copy of; an Edition with none is absent.
    editions: dict[UUID, Available]
    # The name of every Location in ``elsewhere`` and every Deck in ``kept``.
    places: dict[UUID, Place]
    # Every Deck that lists one of the given Editions, oldest first (``Allocation.order``).
    order: tuple[UUID, ...]


def available_to(conn, user_id: str, editions: Iterable[UUID], counting: WantListCounting,
                 deck_id: UUID | None = None) -> Availability:
    """The copies of each of ``editions`` available to the Deck ``deck_id`` (Replace), or to a new Deck counted as the
    newest when it is None, under ``counting``; see the module docstring. The caller holds the owner row lock, read
    ``counting`` under it, and checked that ``deck_id`` is one of the owner's Decks. Its reads are ``allocate``'s and one
    range read of the Locations it names, so the work grows with the given Editions' Holdings and the Deck List lines
    naming them."""
    allocation = allocate(conn, user_id, editions, counting)
    ids = {location for found in allocation.places.values() for location in found} | set(allocation.order)
    if deck_id is not None:
        ids.add(deck_id)
    rows = {row['id']: row for row in conn.execute(
        'SELECT id,name,kind,created_at FROM location WHERE owner_id=%s AND id=ANY(%s)',
        (user_id, sorted(ids)))} if ids else {}

    def age(deck: UUID):
        return rows[deck]['created_at'], deck

    def loose_first(place: tuple[UUID, int]):
        row = rows[place[0]]
        return row['kind'] == 'deck', row['name'].casefold(), place[0]

    found: dict[UUID, Available] = {}
    for edition, held in allocation.places.items():
        # Other Decks' lines naming the Edition, oldest first; the asking Deck's own lines are being replaced.
        others = [allocation.lines[(deck, edition)] for deck in allocation.order
                  if deck != deck_id and (deck, edition) in allocation.lines]
        # The rule without the asking Deck: its copies come out of the pool, and its lines are being replaced. Copies
        # reserved from the asking Deck's own Holding go with it: those the rule places there, never the raw picks,
        # which may name copies that have since moved out of it.
        whole = allocation.copies[edition]
        picked = {location: copies for location, copies in whole.picked.items() if location != deck_id}
        placed_here = (whole.reserved_beyond.get(deck_id, 0) + whole.reserved_own.get(deck_id, 0)
                       if deck_id is not None else 0)
        rule = spare_rule({location: copies for location, copies in held.items() if location != deck_id},
                          {line.deck_id: line.quantity for line in others}, whole.reserved - placed_here, picked)
        promised = rule.reserved_beyond
        spare = sorted(((location, copies - promised.get(location, 0)) for location, copies in rule.beyond.items()
                        if copies > promised.get(location, 0)), key=loose_first)
        spare_copies = rule.spare
        if counting == 'all_at_once':
            older = [line for line in others if deck_id is None or age(line.deck_id) < age(deck_id)]
            # An older Deck's Borrowed Copies fill its line, so it takes no Spare Copy for them (#254).
            handed = _hand_out(((line.deck_id, line.quantity - line.held - line.borrowed) for line in older),
                               spare_copies)
            elsewhere = _first(spare, spare_copies - sum(handed.values()))
            kept: list[Kept] = []
            for line in others:
                if line.held:
                    kept.append(Kept(line.deck_id, line.held, False))
                if handed.get(line.deck_id):
                    kept.append(Kept(line.deck_id, handed[line.deck_id], True))
        else:
            own_promised = rule.reserved_own
            elsewhere = _first(spare, spare_copies) + tuple(
                (line.deck_id, line.held - own_promised.get(line.deck_id, 0)) for line in others
                if line.held > own_promised.get(line.deck_id, 0))
            kept = []
        found[edition] = Available(edition_id=edition, in_deck=held.get(deck_id, 0) if deck_id is not None else 0,
                                   elsewhere=elsewhere, kept=tuple(kept))
    return Availability(counting=counting, editions=found,
                        places={location: Place(row['name'], row['kind'] == 'deck') for location, row in rows.items()},
                        order=allocation.order)


def _first(places: list[tuple[UUID, int]], copies: int) -> tuple[tuple[UUID, int], ...]:
    """The first ``copies`` copies of ``places``, in order."""
    taken: list[tuple[UUID, int]] = []
    for location, available in places:
        if copies <= 0:
            break
        taken.append((location, min(available, copies)))
        copies -= taken[-1][1]
    return tuple(taken)
