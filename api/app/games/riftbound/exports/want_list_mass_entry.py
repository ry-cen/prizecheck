"""Riftbound's Buy on TCGplayer from the Want List: exactly what the Want List shows for the same scope (``deck=<id>``, or
every Deck), split into a main and a Foil list as the Deck's export is (``deck_mass_entry``).

The answer, the three pins of the ``.txt`` download and its refusals are ``app.core.decks.mass_entry_export``. It reads no
prices and writes nothing.
"""
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from app.core.decks import mass_entry_export as core
from app.core.decks.mass_entry import name_order
from app.core.decks.want_list import capture_want_list
from app.games.riftbound.exports.deck_mass_entry import BuyList, download, list_rows, view_fields
from app.games.riftbound.identity import verified_user
from app.games.riftbound.runtime import RIFTBOUND

router = APIRouter(prefix='/api/want-list/exports', tags=['want-list'])


class WantListMassEntryView(core.WantListMassEntryView):
    foil: core.MassEntryListView | None  # The Foil list; null when it would hold no copies.


def needed_rows(user_id: str, deck_id: UUID | None):
    """One Want List capture, then the cards it still needs; no lock is held across the two."""
    capture = capture_want_list(user_id, deck_id, connect=RIFTBOUND.connect, root_unsorted=RIFTBOUND.root_unsorted)
    rows = list_rows(core.needed_quantities(capture))
    return capture, {name: sorted(items, key=name_order) for name, items in rows.items()}


@router.get('/tcgplayer', response_model=WantListMassEntryView)
def want_list_tcgplayer_export(deck: UUID | None = None, user_id: str = Depends(verified_user)):
    capture, rows = needed_rows(user_id, deck)
    return WantListMassEntryView(**view_fields(rows), **core.want_list_fields(capture))


@router.get('/tcgplayer.txt')
def want_list_tcgplayer_download(owner_revision: int = Query(ge=0), settings_revision: int = Query(ge=1),
                                 deck_lists: str = Query(pattern=r'^[0-9a-f]{32}$'), deck: UUID | None = None,
                                 buy_list: BuyList = Query('main', alias='list'),
                                 user_id: str = Depends(verified_user)):
    capture, rows = needed_rows(user_id, deck)
    core.check_want_list_pins(capture, owner_revision=owner_revision, deck_lists=deck_lists,
                              settings_revision=settings_revision)
    return download(rows[buy_list], 'NOTHING_NOT_OWNED')
