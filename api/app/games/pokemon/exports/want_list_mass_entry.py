"""Buy on TCGplayer from the Want List (decklist import #210; spec "The Want List", ``/exports/tcgplayer``).

``GET /api/want-list/exports/tcgplayer`` (optional ``deck=<id>``) is the TCGplayer Mass Entry export of exactly what
the Want List shows for the same scope, under the account's counting setting: the combined total with no ``deck``, or
that Deck's needs with one. It reuses the private Deck export's rows and formatter (``deck_mass_entry.input_rows`` and
``formatted``) and the game-free view and download (``app.core.decks.mass_entry_export``), so its link, text, coverage
reasons and less-specific rows are the Deck export's.

``.../tcgplayer.txt`` downloads the same text, pinned to the answer the page prepared: the inventory revision (409
``INVENTORY_CHANGED``), the Deck Lists digest (409 ``DECK_LIST_CHANGED``) and the settings revision (409
``SETTINGS_CHANGED``); none of the three moves another. Nothing to buy is 422 ``NOTHING_NOT_OWNED``.

It reads no prices, quotes or Live data and writes nothing: it is not a price access and carries no gateway budget.
"""
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from .deck_mass_entry import formatted, input_rows
from app.core.inventory.location_tree import error
from app.identity import verified_user
from app.core.decks import mass_entry_export as core
from app.core.decks.mass_entry import name_order
from app.games.pokemon.decks.want_list_capture import capture_want_list

router = APIRouter(prefix='/api/want-list/exports', tags=['want-list'])


class WantListMassEntryView(core.WantListMassEntryView):
    pass  # Pokémon's own class, as in ``deck_mass_entry.MassEntryView``.


def needed_rows(user_id: str, deck_id: UUID | None):
    """One Want List capture, then the current mappings of what it still needs; no lock is held across the two."""
    capture = capture_want_list(user_id, deck_id)
    return capture, sorted(input_rows(core.needed_quantities(capture)), key=name_order)


@router.get('/tcgplayer', response_model=WantListMassEntryView)
def want_list_tcgplayer_export(deck: UUID | None = None, user_id: str = Depends(verified_user)):
    capture, rows = needed_rows(user_id, deck)
    return WantListMassEntryView(**core.view_fields(formatted(rows)), **core.want_list_fields(capture))


@router.get('/tcgplayer.txt')
def want_list_tcgplayer_download(owner_revision: int = Query(ge=0), settings_revision: int = Query(ge=1),
                                 deck_lists: str = Query(pattern=r'^[0-9a-f]{32}$'), deck: UUID | None = None,
                                 user_id: str = Depends(verified_user)):
    capture, rows = needed_rows(user_id, deck)
    core.check_want_list_pins(capture, owner_revision=owner_revision, deck_lists=deck_lists,
                              settings_revision=settings_revision)
    export = formatted(rows)
    if export.status == 'empty':
        error(422, 'NOTHING_NOT_OWNED')
    return core.text_download(export)
