"""Riftbound's Want List route: ``GET /api/want-list``. The capture, the counting and the answer are
``app.core.decks.want_list``; each line also lists the versions of its card the collector owns (#952, ``owned_versions``)."""
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.decks import want_list as core
from app.core.decks.swap_hints import edition_order, options
from app.core.inventory.collection import edition_display
from app.games.riftbound.decks.owned_versions import read_owned_versions
from app.games.riftbound.identity import verified_user
from app.games.riftbound.runtime import RIFTBOUND

VERSION_FIELDS = ('name', 'set_name', 'collector_number', 'descriptor', 'image_url')

router = APIRouter(prefix='/api/want-list', tags=['want-list'])


class OwnedVersion(BaseModel):
    """Another Edition of the line's card, with copies the line's Deck can count."""
    edition_id: UUID
    name: str
    set_name: str
    collector_number: str
    descriptor: dict
    image_url: str | None
    count: str    # The copies a switch moves: the lesser of the line's need and the copies available.
    listed: str   # That Edition's quantity on this Deck's list now; "0" means a switch adds the line.


class WantListLine(core.WantListLine):
    """One Deck List line that still needs copies. ``held + borrowed + spare + other_decks + lent + need ==
    quantity``."""
    versions: list[OwnedVersion]  # Most copies available first; empty when there is none to switch to.


class WantListSection(core.WantListSection):
    lines: list[WantListLine]


class WantList(core.WantList):
    sections: list[WantListSection]


@router.get('', response_model=WantList)
def want_list(deck: UUID | None = None, user_id: str = Depends(verified_user)):
    """Each line shows its card with the display fields a Holding of the Edition carries (``edition_display``)."""
    capture = core.capture_want_list(user_id, deck, connect=RIFTBOUND.connect, root_unsorted=RIFTBOUND.root_unsorted,
                                     extra=read_owned_versions)
    needs = {shown.id: capture.needs(shown.id) for shown in capture.shown()}
    offered = options(capture.extra, [captured.id for captured in capture.decks], edition_order)
    with RIFTBOUND.connect() as conn:
        found = edition_display(conn, {line.edition_id for lines in needs.values() for line in lines}
                                | {hint.edition_id for (deck_id, _), hints in offered.items() if deck_id in needs for hint in hints})
    display = {edition: {**fields, 'name': fields['printing_name']} for edition, fields in found.items()}
    for lines in needs.values():
        lines.sort(key=core.card_order(display))

    def versions(deck_id: UUID, edition: UUID) -> dict:
        return {'versions': [
            OwnedVersion(edition_id=hint.edition_id, count=str(hint.count), listed=str(hint.listed),
                         **{key: display[hint.edition_id][key] for key in VERSION_FIELDS})
            for hint in offered.get((deck_id, edition), ())]}

    return core.want_list_answer(capture, needs, display, line=WantListLine, section=WantListSection, answer=WantList,
                                 line_extra=versions)
