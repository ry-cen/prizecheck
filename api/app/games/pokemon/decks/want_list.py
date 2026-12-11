"""The Want List route (decklist import #209; spec "The Want List"): ``GET /api/want-list``.

The capture, the counting and the answer are game-free and live in ``app.core.decks.want_list``; this route adds the
Pokémon line display (``line_display.read_line_display``) and the Swap hints (``want_list_capture``).
"""
from uuid import UUID

from fastapi import APIRouter, Depends

from app.core.catalog.card_facts import number_order
from app.core.decks.swap_hints import GroupEdition, hints, swap_hint
from app.core.decks.want_list import card_order, want_list_answer
from app.db import connect
from app.games.pokemon.decks.line_display import read_line_display
from app.games.pokemon.decks.want_list_capture import WantList, WantListLine, WantListSection, capture_want_list
from app.identity import verified_user

router = APIRouter(prefix='/api/want-list', tags=['want-list'])


@router.get('', response_model=WantList)
def want_list(deck: UUID | None = None, user_id: str = Depends(verified_user)):
    capture = capture_want_list(user_id, deck, swaps=True)
    needs = {shown.id: capture.needs(shown.id) for shown in capture.shown()}
    with connect() as conn:
        display = read_line_display(conn, {line.edition_id for lines in needs.values() for line in lines})
    for lines in needs.values():
        lines.sort(key=card_order(display))

    # The Swap hints (#211), handed out in the same card order over every Deck, oldest first.
    def group_order(edition: GroupEdition):
        return edition.name.casefold(), edition.set_name, number_order(edition.collector_number), edition.edition_id

    offered = hints(capture.extra, [captured.id for captured in capture.decks], group_order)
    return want_list_answer(capture, needs, display, line=WantListLine, section=WantListSection, answer=WantList,
                            line_extra=lambda deck_id, edition: {
                                'swap': swap_hint(offered.get((deck_id, edition)), capture.extra)})
