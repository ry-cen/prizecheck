"""Riftbound's private Deck TCGplayer Mass Entry export, as two lists to buy.

The choice of copies (``scope``), the answer, the revision checks and the download are
``app.core.decks.mass_entry_export``; this module binds them to Riftbound's database, products and product line. It
reads no prices and writes nothing.

A Riftbound Card Printing is one TCGplayer product, whatever its finish, so neither a link nor a text line can say
which finish to buy. TCGplayer's finish choice covers a whole list. The Foil copies of cards that also come in Normal
therefore go in their own list (``foil``), and every other copy goes in the main one.
"""
from typing import Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Query

from app.core.decks import mass_entry_export as core
from app.core.decks.deck_list_capture import capture_deck_list
from app.core.decks.mass_entry import MassEntryExport, MassEntryInputRow, format_mass_entry
from app.core.decks.mass_entry_export import MassEntryScope
from app.core.inventory.location_tree import error
from app.games.riftbound.identity import verified_user
from app.games.riftbound.runtime import RIFTBOUND

router = APIRouter(prefix='/api/decks', tags=['deck-exports'])
PRODUCTLINE = 'Riftbound League of Legends Trading Card Game'  # TCGplayer's full name; a shorter one selects nothing.
BuyList = Literal['main', 'foil']

# The finish is ``descriptor``'s: ``descriptor_key`` keeps the finish an owner's correction replaced.
CARDS = """SELECT e.id AS edition_id,p.id AS printing_id,coalesce(pd.display_name,ci.display_name) AS name,
  CASE WHEN p.source='tcgcsv' THEN p.source_id END AS product_id,psc.set_code,
  coalesce(pd.collector_number,'') AS collector_number,
  coalesce(e.descriptor->>'finish'='foil',false) AND EXISTS (SELECT 1 FROM catalog_edition other
    WHERE other.printing_id=p.id AND other.descriptor->>'finish'='normal') AS in_foil_list
  FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
  JOIN catalog_identity ci ON ci.id=p.identity_id
  JOIN catalog_printing_set_code psc ON psc.printing_id=p.id
  LEFT JOIN catalog_printing_display pd ON pd.printing_id=p.id WHERE e.id=ANY(%s)"""


class MassEntryView(core.MassEntryView):
    foil: core.MassEntryListView | None  # The Foil list; null when it would hold no copies.


def list_rows(quantities: dict[UUID, int]) -> dict[BuyList, list[MassEntryInputRow]]:
    """The formatter's rows of each list for ``{edition_id: positive copies}``, in that order, read in one snapshot.
    Shared with the Want List's export."""
    rows: dict[BuyList, list[MassEntryInputRow]] = {'main': [], 'foil': []}
    if quantities:
        with RIFTBOUND.connect() as conn:
            conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
            with conn.transaction():
                cards = {row['edition_id']: row for row in conn.execute(CARDS, (list(quantities),))}
        for edition_id, quantity in quantities.items():
            card = cards[edition_id]
            product = card['product_id']
            printed = (card['set_code'], card['collector_number'])
            rows['foil' if card['in_foil_list'] else 'main'].append(MassEntryInputRow(
                key=str(edition_id), printing_key=str(card['printing_id']), display_name=card['name'], quantity=quantity,
                product_id=int(product) if product else None, specificity=printed if product and all(printed) else None))
    return rows


def formatted(rows: list[MassEntryInputRow]) -> MassEntryExport:
    return format_mass_entry(rows, productline=PRODUCTLINE)


def view_fields(rows: dict[BuyList, list[MassEntryInputRow]]) -> dict:
    """The main list's fields and ``foil``, for either answer."""
    foil = core.MassEntryListView(**core.view_fields(formatted(rows['foil']))) if rows['foil'] else None
    return {**core.view_fields(formatted(rows['main'])), 'foil': foil}


def download(rows: list[MassEntryInputRow], empty_code: str):
    if not rows:
        error(422, empty_code)
    return core.text_download(formatted(rows))


def captured_rows(deck_id: UUID, user_id: str, scope: MassEntryScope):
    """One consistent Deck List capture, then its cards; no lock is held across the two."""
    contents = capture_deck_list(deck_id, user_id, connect=RIFTBOUND.connect, root_unsorted=RIFTBOUND.root_unsorted)
    return contents, list_rows(core.deck_quantities(contents, scope))


@router.get('/{deck_id}/exports/tcgplayer', response_model=MassEntryView)
def tcgplayer_export(deck_id: UUID, scope: MassEntryScope = Query('not_owned'), user_id: str = Depends(verified_user)):
    contents, rows = captured_rows(deck_id, user_id, scope)
    return MassEntryView(**view_fields(rows), **core.deck_fields(contents, scope))


@router.get('/{deck_id}/exports/tcgplayer.txt')
def tcgplayer_download(deck_id: UUID, owner_revision: int = Query(ge=0), scope: MassEntryScope = Query('not_owned'),
                       deck_list_revision: int | None = Query(None, ge=1),
                       settings_revision: int | None = Query(None, ge=1), buy_list: BuyList = Query('main', alias='list'),
                       user_id: str = Depends(verified_user)):
    contents, rows = captured_rows(deck_id, user_id, scope)
    core.check_deck_pins(contents, scope, owner_revision=owner_revision, deck_list_revision=deck_list_revision,
                         settings_revision=settings_revision)
    return download(rows[buy_list], 'DECK_EMPTY' if scope == 'deck_list' else 'NOTHING_NOT_OWNED')
