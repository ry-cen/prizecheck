"""Pokémon's Friends' card routes (social network #250 and #251, spec "Friend-facing reads: one choke point"). The reads
of Friends' cards are game-free and live in ``app.core.social.friend_reads``; this module decides which Card Editions
match a card the viewer wants, and never reads a Friend's copies itself.

``GET /api/social/collections/{handle}`` is a Friend's Collection. The cards that match are those the viewer's Want List
still needs, over every Deck, under the viewer's ``printings`` choice (``reach``).

``GET /api/social/want-list-matches`` (#251) covers each card the viewer's Want List still needs: every Deck, or the one
in ``deck``, under the account's counting setting. It is its own read, never part of ``GET /api/want-list``: it carries no
need and no Deck, and the page takes both from the Want List's combined total. ``GET /api/social/card-matches`` (#251)
answers the Friends' copies of one Card Printing for the card popup.

**Collection and card-popup matching** (``reach``) follows the viewer's choice of printings, the one Decklist Import
calls Exact printings and Use cards I own: ``exact`` reaches every Edition of the wanted card's own Card Printing (any finish); ``reprint_group`` also
reaches every Edition of the other Card Printings in its effective Reprint Group (``catalog_reprint_group_member``),
whose copies are marked ``other_printing``. A Printing in no Reprint Group, every Basic Energy among them, reaches only
itself: Decklist Import's Basic Energy grouping doesn't apply, as for the Want List's Swap hint.

The viewer's Want List is read with ``want_list_capture.capture_want_list`` in its own transaction, under the viewer's
owner lock; the Friend read runs afterwards on its own connection, under no lock.
"""
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from app.core.social.friend_reads import (
    CardMatches, FriendCollection, WantListMatches, friend_by_handle, friend_collection_page, matches, want_list_friends)
from app.db import connect
from app.games.pokemon.decks.want_list_capture import capture_want_list
from app.identity import verified_user

router = APIRouter(prefix='/api/social', tags=['social'])

# Which other Card Editions count for a wanted one: its own Printing's (any finish), or also the other Printings of its
# Reprint Group. Decklist Import's Exact printings and Use cards I own.
Printings = Literal['exact', 'reprint_group']

# Every Edition each wanted Edition reaches (see the module docstring), and whether it is of another Printing.
REACH = """WITH wanted AS (
    SELECT e.id AS wanted_id, e.printing_id FROM catalog_edition e WHERE e.id = ANY(%(editions)s::uuid[])
  ), reached AS (
    SELECT w.wanted_id, w.printing_id, false AS other_printing FROM wanted w
    UNION
    SELECT w.wanted_id, g.printing_id, true FROM wanted w
      JOIN catalog_reprint_group_member mine ON mine.printing_id = w.printing_id
      JOIN catalog_reprint_group_member g ON g.group_id = mine.group_id AND g.printing_id <> w.printing_id
      WHERE %(group)s
  )
  SELECT r.wanted_id, e.id AS edition_id, r.other_printing
  FROM reached r JOIN catalog_edition e ON e.printing_id = r.printing_id"""


def reach(conn, wanted_ids, printings: Printings) -> dict[UUID, dict[UUID, bool]]:
    """For each wanted Edition, every Edition that counts for it under ``printings``, with True for an Edition of
    another Card Printing. A wanted Edition always reaches itself."""
    wanted = sorted(set(wanted_ids))
    if not wanted:
        return {}
    found: dict[UUID, dict[UUID, bool]] = {}
    for row in conn.execute(REACH, {'editions': wanted, 'group': printings == 'reprint_group'}):
        found.setdefault(row['wanted_id'], {})[row['edition_id']] = row['other_printing']
    return found


def wanted_editions(user_id: str, deck_id: UUID | None = None) -> list[UUID]:
    """The Card Editions the viewer's Want List still needs, over every Deck or the one in scope: exactly the cards of
    its combined total, under the account's counting setting. Raises 404 DECK_NOT_FOUND for a Deck that isn't theirs."""
    capture = capture_want_list(user_id, deck_id)
    return sorted({line.edition_id for shown in capture.shown() for line in capture.needs(shown.id)})


@router.get('/collections/{handle}', response_model=FriendCollection)
def friend_collection(handle: str, show: Literal['wanted', 'all'] = 'wanted', q: str = Query('', max_length=100),
                      printings: Printings = 'reprint_group', page: int = Query(0, ge=0, le=100_000),
                      user_id: str = Depends(verified_user)):
    """One page of a Friend's Collection: the cards they could lend now. 404 FRIEND_NOT_FOUND unless ``handle`` is one
    of the viewer's Friends."""
    # Resolve the Handle before anything costs: a refusal pays for no Want List read.
    friend = friend_by_handle(user_id, handle)
    wanted = wanted_editions(user_id)
    with connect() as conn:
        reached = {edition for editions in reach(conn, wanted, printings).values() for edition in editions}
        return friend_collection_page(conn, user_id, friend, reached, show=show, q=q, page=page)


@router.get('/want-list-matches', response_model=WantListMatches)
def want_list_matches(deck: UUID | None = None, user_id: str = Depends(verified_user)):
    """Friends' cards for the Want List (#251): for each card the Want List still needs, over every Deck or the one in
    ``deck`` and under the account's counting setting, the Friends' copies allowed by each card's Will accept choice.
    Its own read, apart from the Want List's: a Friend's change never moves the Want List's revisions. 404 DECK_NOT_FOUND for a
    Deck that isn't the viewer's."""
    wanted = wanted_editions(user_id, deck)
    with connect() as conn:
        return want_list_friends(conn, user_id, wanted)


@router.get('/card-matches', response_model=CardMatches)
def card_matches(printing_id: UUID, printings: Printings = 'reprint_group', user_id: str = Depends(verified_user)):
    """Friends who have this card (#251, the card popup): the Friends' copies of every Edition of the Card Printing,
    and under ``reprint_group`` of the other Printings of its Reprint Group too. An unknown Printing has none."""
    with connect() as conn:
        own = [row['id'] for row in conn.execute('SELECT id FROM catalog_edition WHERE printing_id=%s', (printing_id,))]
        reached: dict[UUID, bool] = {}
        for reaches in reach(conn, own, printings).values():
            for edition, other in reaches.items():
                reached[edition] = reached.get(edition, True) and other
        has_friends, found = matches(conn, user_id, {printing_id: reached} if reached else {})
    return CardMatches(has_friends=has_friends, copies=found.get(printing_id, []))
