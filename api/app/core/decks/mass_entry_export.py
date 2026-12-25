"""The TCGplayer Mass Entry export answers of a Deck and of the Want List, and their text download; game-free.

A game captures the Deck (``deck_list_capture``) or the Want List (``want_list``), takes the copies to send from
``deck_quantities`` or ``needed_quantities``, turns them into its own rows (names, products, set codes) and formats them
with its own product line (``mass_entry.format_mass_entry``). ``view_fields`` with ``deck_fields`` or ``want_list_fields``
then fills the answer. A game may pass them to its own subclass of the view.

A download is pinned to the answer the page prepared: ``check_deck_pins`` and ``check_want_list_pins`` refuse it with 409
once a revision has moved.

Contract: docs/prices.md ("Private Deck exports read the Deck List", "Want List cost").
"""
from typing import Literal
from uuid import UUID

from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.core.decks.deck_list_capture import DeckListCapture
from app.core.decks.mass_entry import MassEntryExport, iter_mass_entry_text, mass_entry_text
from app.core.decks.want_list import WantListCapture, combined
from app.core.inventory.location_tree import error
from app.core.inventory.settings import WantListCounting

INLINE_LIMIT_BYTES = 256 * 1024
NO_STORE = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}
MassEntryScope = Literal['not_owned', 'deck_list']


class MassEntryLineView(BaseModel):
    quantity: str
    text: str
    less_specific: bool


class MassEntryListView(BaseModel):
    """One list to buy: the fields ``view_fields`` fills."""
    status: Literal['link', 'text', 'empty']
    url: str | None
    fallback_reason: Literal['missing_mapping', 'encoded_length', 'quantity_unsupported'] | None
    text: str | None
    inline: bool
    byte_length: int
    lines: list[MassEntryLineView]
    line_count: int
    less_specific_count: int
    total_copies: str


class MassEntryView(MassEntryListView):
    """A private Deck's export."""
    # Deck Lists 08. Always filled; the defaults only keep both optional in the generated client, whose panel type
    # (``MassEntryResult``) is shared with the Published Deck view that has neither.
    scope: MassEntryScope = 'not_owned'
    owner_revision: int
    deck_list_revision: int | None = None
    catalog_revision: int
    # Decklist import #208: the Want List counting setting the ``not_owned`` scope follows and the settings revision it
    # was read at. Always filled; optional for the same reason as ``scope``.
    want_list_counting: WantListCounting | None = None
    settings_revision: int | None = None


class WantListMassEntryView(MassEntryListView):
    """The Want List's export."""
    # The answer it belongs to, as ``GET /api/want-list`` names it.
    deck_id: UUID | None
    want_list_counting: WantListCounting
    settings_revision: int
    owner_revision: int
    deck_lists_digest: str


def deck_quantities(contents: DeckListCapture, scope: MassEntryScope) -> dict[UUID, int]:
    """The copies ``scope`` sends, by Edition, in the Deck List's order."""
    if scope == 'deck_list':
        return {line.edition_id: line.quantity for line in contents.lines}
    return {line.edition_id: line.need for line in contents.lines if line.need > 0}


def needed_quantities(capture: WantListCapture) -> dict[UUID, int]:
    """The copies the Want List still needs in its scope, by Edition."""
    needs = {deck.id: capture.needs(deck.id) for deck in capture.shown()}
    return {edition: need for edition, need, _ in combined(capture, needs)}


def view_fields(export: MassEntryExport) -> dict:
    """The fields every Mass Entry view shares: one inline/text/lines decision for all of them."""
    size = sum(len(chunk.encode()) for chunk in iter_mass_entry_text(export))
    inline = size <= INLINE_LIMIT_BYTES
    return {'status': export.status, 'url': export.url, 'fallback_reason': export.fallback_reason,
            'text': mass_entry_text(export) if inline and export.status == 'text' else None,
            'inline': inline, 'byte_length': size,
            'lines': [MassEntryLineView(quantity=str(line.quantity), text=line.text, less_specific=line.less_specific)
                      for line in export.lines] if inline else [],
            'line_count': len(export.lines), 'less_specific_count': sum(line.less_specific for line in export.lines),
            'total_copies': str(export.total_copies)}


def deck_fields(contents: DeckListCapture, scope: MassEntryScope) -> dict:
    return {'scope': scope, 'owner_revision': contents.owner_revision,
            'deck_list_revision': contents.deck_list_revision, 'catalog_revision': contents.catalog_revision,
            'want_list_counting': contents.want_list_counting, 'settings_revision': contents.settings_revision}


def want_list_fields(capture: WantListCapture) -> dict:
    return {'deck_id': capture.scope, 'want_list_counting': capture.counting,
            'settings_revision': capture.settings_revision, 'owner_revision': capture.owner_revision,
            'deck_lists_digest': capture.deck_lists_digest}


def check_deck_pins(contents: DeckListCapture, scope: MassEntryScope, *, owner_revision: int,
                    deck_list_revision: int | None, settings_revision: int | None) -> None:
    if contents.owner_revision != owner_revision:
        error(409, 'INVENTORY_CHANGED')
    if deck_list_revision is not None and contents.deck_list_revision != deck_list_revision:
        error(409, 'DECK_LIST_CHANGED')
    # The not-owned copies follow the counting setting, which moves neither revision above (decklist import #208).
    if scope == 'not_owned' and settings_revision is not None and contents.settings_revision != settings_revision:
        error(409, 'SETTINGS_CHANGED')


def check_want_list_pins(capture: WantListCapture, *, owner_revision: int, deck_lists: str,
                         settings_revision: int) -> None:
    if capture.owner_revision != owner_revision:
        error(409, 'INVENTORY_CHANGED')
    if capture.deck_lists_digest != deck_lists:
        error(409, 'DECK_LIST_CHANGED')
    if capture.settings_revision != settings_revision:
        error(409, 'SETTINGS_CHANGED')


def text_download(export: MassEntryExport, headers=None) -> StreamingResponse:
    return StreamingResponse((chunk.encode() for chunk in iter_mass_entry_text(export)),
                             media_type='text/plain; charset=utf-8',
                             headers={**NO_STORE, 'Content-Disposition': 'attachment; filename="tcgplayer-mass-entry.txt"',
                                      **(headers or {})})
