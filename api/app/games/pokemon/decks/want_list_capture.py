"""Pokémon's Want List (decklist import #209; spec "The Want List"): the game-free capture, counting and answer are
``app.core.decks.want_list``; this module binds them to Pokémon's database and adds what only Pokémon has.

The Swap hint (#211, ``swap_hints``) is ``WantListLine.swap``. The route asks the capture for it (``swaps=True``), which
reads the Reprint Groups of the lines that still need copies in the same transaction; other callers don't pay for it.
The collector's Will accept choices (Trading #275, ``trade_accept``) widen only the hint: no count, total, export or
pin reads them. None of the three pins the cost and the Mass Entry export are paired on (``owner_revision``,
``settings_revision`` and ``deck_lists_digest``) covers the hint, and a Will accept choice moves none of them. The cost
of the same scope (#210) and its Mass Entry export reuse ``capture_want_list`` and ``combined``.
"""
from uuid import UUID

from app.core.decks import want_list as core
from app.core.decks.swap_hints import SwapHint
from app.core.game_runtime import RootUnsorted
from app.db import connect
from app.games.pokemon.decks.swap_hints import read_swaps


class WantListLine(core.WantListLine):
    """One Deck List line that still needs copies. ``held + borrowed + spare + other_decks + lent + need ==
    quantity``."""
    swap: SwapHint | None = None  # Another Edition of the line's Reprint Group the collector can Swap in (#211).


class WantListSection(core.WantListSection):
    lines: list[WantListLine]


class WantList(core.WantList):
    sections: list[WantListSection]


def capture_want_list(user_id: str, deck_id: UUID | None = None, timeout_ms: int | None = None,
                      swaps: bool = False) -> core.WantListCapture:
    """The core capture on Pokémon's database. Raises 404 ``DECK_NOT_FOUND`` when ``deck_id`` names a missing, foreign or
    non-Deck Location. ``timeout_ms`` bounds every statement and lock wait, for a budgeted caller (#210). ``swaps``
    also reads what the Swap hints of the lines in scope need (#211) into the capture's ``extra``."""
    return core.capture_want_list(user_id, deck_id, connect=connect, root_unsorted=RootUnsorted.MANAGEABLE,
                                  timeout_ms=timeout_ms, extra=read_swaps if swaps else None)
