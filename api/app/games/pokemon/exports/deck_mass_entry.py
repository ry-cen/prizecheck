"""Private Deck TCGplayer Mass Entry export.

Reads one complete, atomically captured Deck List (``capture_deck_list``) and the current verified
product mappings from PostgreSQL. It reads no prices, quotes or Live data and writes nothing.

The ``scope`` (Deck Lists 08) chooses the copies: ``not_owned`` (the default, Buy missing) sends only
the copies each line still needs under the account's Want List counting setting (``copy_allocation``,
decklist import #208), the cards the collector would buy; copies the setting counts as owned are left
out because they would be moved in. ``deck_list`` sends every line at its full quantity.

The game-free answer, revision checks and download are ``app.core.decks.mass_entry_export``; this module binds them to
Pokémon's database, products and product line.
"""
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Query

from ..prices.catalog_targets import edition_targets
from app.core.decks import mass_entry_export as core
from app.core.decks.deck_list_capture import capture_deck_list
from app.core.decks.mass_entry import (MAX_LINK_QUANTITY, MAX_URL_BYTES, MassEntryExport, MassEntryInputRow,
                                       format_mass_entry)
from app.core.decks.mass_entry_export import MassEntryScope
from app.core.inventory.location_tree import error
from app.db import connect
from app.games.pokemon.runtime import POKEMON
from app.identity import verified_user

router = APIRouter(prefix='/api/decks', tags=['deck-exports'])
PRODUCTLINE = 'Pokemon'  # TCGplayer's Mass Entry product line


class MassEntryView(core.MassEntryView):
    pass  # Each game's route answers with its own class, as for ``DeckCost``, so a game can add fields.


def input_rows(quantities: dict[UUID, int]) -> list[MassEntryInputRow]:
    """The formatter's rows for ``{edition_id: positive copies}``: each Edition's Printing, name and current verified
    product, read in one REPEATABLE READ snapshot. Shared with the Want List's export (decklist import #210)."""
    rows = []
    if quantities:
        ids = list(quantities)
        with connect() as conn:
            conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
            with conn.transaction():
                names = {row['edition_id']: row for row in conn.execute("""SELECT e.id AS edition_id,p.id AS printing_id,
                  coalesce(d.display_name,ci.display_name) AS name FROM catalog_edition e
                  JOIN catalog_printing p ON p.id=e.printing_id JOIN catalog_identity ci ON ci.id=p.identity_id
                  LEFT JOIN catalog_printing_display d ON d.printing_id=p.id WHERE e.id=ANY(%s)""", (ids,))}
                targets = edition_targets(conn, ids)
        for edition_id in ids:
            named = names[edition_id]
            target = targets.get(edition_id)
            rows.append(MassEntryInputRow(
                key=str(edition_id), printing_key=str(named['printing_id']), display_name=named['name'],
                quantity=quantities[edition_id], product_id=target.product_id if target else None,
                specificity=None))  # No verified TCGplayer set/number crosswalk exists; rows stay name-only.
    return rows


def captured_rows(deck_id: UUID, user_id: str, scope: MassEntryScope):
    """One consistent Deck List capture, then the current mappings; no lock is held across the two."""
    contents = capture_deck_list(deck_id, user_id, connect=connect, root_unsorted=POKEMON.root_unsorted)
    return contents, input_rows(core.deck_quantities(contents, scope))


def formatted(rows) -> MassEntryExport:
    """Pokémon's one formatter call, with this module's link limits (read at call time, so tests can patch them)."""
    return format_mass_entry(rows, productline=PRODUCTLINE, max_url_bytes=MAX_URL_BYTES,
                             max_link_quantity=MAX_LINK_QUANTITY)


@router.get('/{deck_id}/exports/tcgplayer', response_model=MassEntryView)
def tcgplayer_export(deck_id: UUID, scope: MassEntryScope = Query('not_owned'), user_id: str = Depends(verified_user)):
    contents, rows = captured_rows(deck_id, user_id, scope)
    return MassEntryView(**core.view_fields(formatted(rows)), **core.deck_fields(contents, scope))


@router.get('/{deck_id}/exports/tcgplayer.txt')
def tcgplayer_download(deck_id: UUID, owner_revision: int = Query(ge=0), scope: MassEntryScope = Query('not_owned'),
                       deck_list_revision: int | None = Query(None, ge=1),
                       settings_revision: int | None = Query(None, ge=1), user_id: str = Depends(verified_user)):
    contents, rows = captured_rows(deck_id, user_id, scope)
    core.check_deck_pins(contents, scope, owner_revision=owner_revision, deck_list_revision=deck_list_revision,
                         settings_revision=settings_revision)
    export = formatted(rows)
    if export.status == 'empty':
        error(422, 'DECK_EMPTY' if scope == 'deck_list' else 'NOTHING_NOT_OWNED')
    return core.text_download(export)
