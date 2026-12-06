"""Deck need and the copies owned outside a scope, per Card Edition (scan sorting spec "Deck need" and "Standing").

For one Card Edition and one scope, ``deck_need`` is the copies the Decks are short, less the loose copies that could
fill them from outside the scope::

    deck_need = max(0, shortfall - available_outside)
    shortfall = sum over Deck List lines naming the Edition of max(0, line quantity - copies of it in that Deck)
    available_outside = Spare Copies of the Edition in Storage Leaves that aren't Decks, outside the scope

A Deck's copies are its own and its Borrowed Copies, as the Pick List counts them (``ownership.read_ownership``), so a
Deck filled with a Friend's copies is not short. The Spare Copies and their places come from the Spare Copy rule
(``allocation.spare_rule``) with the Loan and Trade picks (``counts.reserved_picks``), so promised copies never count.
It counts physical copies and ignores the Want List counting setting. It never offers one Deck's surplus to another:
a sort never takes cards out of a Deck.

The scope is a Location (Sort Unsorted's source) or ``TRAY``, the Scan Tray, whose copies are in no Location yet, so
every Holding is outside it. ``owned_outside`` is every copy the owner holds outside the scope, Decks included.
"""
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from app.borrowed_copies import borrowed_in
from app.core.inventory.allocation import spare_rule
from app.social import counts

TRAY: Literal['tray'] = 'tray'
Scope = UUID | Literal['tray']


@dataclass(frozen=True)
class Standing:
    owned_outside: int  # Copies of the Edition the owner holds outside the scope, Decks included.
    deck_need: int      # Copies the Decks are short, less the Spare Copies outside the scope that could fill them.


def standing(held: Mapping[UUID, int], decks: Iterable[UUID], lines: Mapping[UUID, int],
             borrowed: Mapping[UUID, int], scope: Scope, reserved: int = 0,
             picked: Mapping[UUID | None, int] | None = None) -> Standing:
    """One Edition's standing in ``scope``. ``held``: the owner's Holdings of it, copies by Location id. ``decks``: the
    ids of the owner's Decks among those Locations. ``lines``: the Deck List lines naming it, quantity by Deck id.
    ``borrowed``: Borrowed Copies of it by Deck id. ``reserved`` and ``picked``: its ``counts.reserved_counts`` and
    ``counts.reserved_picks``. Pure."""
    shortfall = sum(max(0, quantity - held.get(deck, 0) - borrowed.get(deck, 0)) for deck, quantity in lines.items())
    copies = spare_rule(held, lines, reserved, picked)
    promised = copies.reserved_beyond
    outside = [location for location in held if location != scope]
    loose = set(outside) - set(decks)
    available = sum(copies.beyond.get(location, 0) - promised.get(location, 0) for location in loose)
    return Standing(owned_outside=sum(held[location] for location in outside),
                    deck_need=max(0, shortfall - available))


def read_standing(conn, user_id: str, edition_ids: Iterable[UUID], scope: Scope) -> dict[UUID, Standing]:
    """Each given Edition's standing in ``scope``, every Edition present. The caller holds the owner row lock
    (``location_tree.owner_and_rows``), which every Holding, Deck List, Loan and Trade writer takes, so the reads below
    see one committed state. They are bounded by the given Editions: their Holdings, the Deck List lines naming them,
    the Borrowed Copies of them in those Decks, and their Loan and Trade promises."""
    editions = sorted(set(edition_ids))
    if not editions:
        return {}
    held: dict[UUID, dict[UUID, int]] = {}
    decks: set[UUID] = set()
    for row in conn.execute("""SELECT h.edition_id,h.location_id,h.quantity,l.kind
      FROM holding h JOIN location l ON l.owner_id=h.owner_id AND l.id=h.location_id
      WHERE h.owner_id=%s AND h.edition_id=ANY(%s)""", (user_id, editions)):
        held.setdefault(row['edition_id'], {})[row['location_id']] = row['quantity']
        if row['kind'] == 'deck':
            decks.add(row['location_id'])
    lines: dict[UUID, dict[UUID, int]] = {}
    for row in conn.execute('SELECT deck_id,edition_id,quantity FROM deck_list_line WHERE owner_id=%s AND edition_id=ANY(%s)',
                            (user_id, editions)):
        lines.setdefault(row['edition_id'], {})[row['deck_id']] = row['quantity']
    borrowed = borrowed_in(conn, user_id, {deck for found in lines.values() for deck in found}, editions)
    reserved = counts.reserved_counts(conn, user_id, editions)
    picked = counts.reserved_picks(conn, user_id, list(reserved)) if reserved else {}
    return {edition: standing(held.get(edition, {}), decks, lines.get(edition, {}),
                              {deck: borrowed.get((deck, edition), 0) for deck in lines.get(edition, {})}, scope,
                              reserved.get(edition, 0), picked.get(edition))
            for edition in editions}
