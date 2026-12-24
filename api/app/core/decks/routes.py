"""The game-free Decks routes (#663, WP-E1 in #683): create, rename or move, the index, the detail and the batch Deck List
change. Deleting a Deck is ``app.core.decks.deck_deletion``'s route. A game mounts them through its ``Capability.DECKS``; Pokémon
serves the same paths from its own modules, whose answers add its Target Format and format results.

A Deck here carries no Format: the Deck List's Target Format column is never read, written or returned. A Deck List line
shows its card with the display fields a Holding of it carries (``HoldingView``) and its Card Types, which the game's
``DeckRules`` read."""
from functools import partial
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.decks.deck_rules import DeckRules
from app.core.decks.index import DeckCover, DeckIndexRow, deck_covers, deck_page
from app.core.decks.ownership import LineOwnership, read_ownership
from app.core.decks.store import (ChangeDeckList, CreateDeck, DeckCoverResult, DeckListLineBase, EditDeck, SetDeckCover,
                                  advance_deck_list_revision, apply_deck_list_changes, change_cover, keep_response, new_deck,
                                  read_cover, read_deck_list, require_deck)
from app.core.game_runtime import GameRuntime, game_runtime, verified_user
from app.core.inventory.collection import edition_display
from app.core.inventory.location_tree import LocationCommandResult, TreeNode, apply_edit, node_model, owner_and_rows, owner_snapshot

router = APIRouter(prefix='/api/decks', tags=['decks'])


class DeckIndexEntry(DeckIndexRow):
    cover: DeckCover | None  # None for an empty Deck List.


class DeckIndexPage(BaseModel):
    decks: list[DeckIndexEntry]
    owner_revision: int
    next_cursor: str | None


class DeckListLineView(DeckListLineBase):
    """A Deck List line with its card's display fields, as a Holding of the Edition shows them, and its Card Types."""
    printing_id: UUID
    printing_name: str
    set_id: str
    set_name: str
    set_code: str
    collector_number: str
    descriptor: dict
    image_url: str | None
    # Empty when the type isn't known, and on a change stored before lines had types, when it is replayed.
    card_types: list[str] = []


class DeckListView(BaseModel):
    revision: int
    lines: list[DeckListLineView]


class DeckView(BaseModel):
    deck: TreeNode
    owner_revision: int
    deck_list: DeckListView
    # Each line's copies in this Deck, elsewhere in the Collection and not owned, read from current Holdings.
    ownership: list[LineOwnership]
    # The collector's picked cover card, always a line on the Deck List, or None while the cover is automatic.
    cover_edition_id: UUID | None


class DeckListChangeResult(BaseModel):
    """The Deck List and its ownership as the change left them. A replay returns them as computed then."""
    deck_id: UUID
    deck_list: DeckListView
    ownership: list[LineOwnership]


def deck_list_parts(conn, user_id: str, deck_id: UUID, rules: DeckRules) -> dict:
    """The Deck List with display data, and each line's ownership. The caller holds the owner lock."""
    def display(conn, editions):
        types = rules.card_types(conn, editions)
        return {edition: {**fields, 'card_types': types.get(edition, [])}
                for edition, fields in edition_display(conn, editions).items()}

    revision, lines = read_deck_list(conn, user_id, deck_id, display=display, line=DeckListLineView)
    return {'deck_list': DeckListView(revision=revision, lines=lines),
            'ownership': read_ownership(conn, user_id, deck_id).lines}


def kept_change(rules: DeckRules, conn, user_id: str, deck_id: UUID, key: UUID, digest: str) -> dict:
    advance_deck_list_revision(conn, user_id, deck_id)
    return keep_response(conn, user_id, key, digest,
                         DeckListChangeResult(deck_id=deck_id, **deck_list_parts(conn, user_id, deck_id, rules)))


def as_kept(conn, stored: dict) -> dict:
    return stored


@router.post('', response_model=LocationCommandResult, status_code=201)
def create_deck(command: CreateDeck, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    return new_deck(command, user_id, connect=game.connect, root_unsorted=game.root_unsorted)


@router.patch('/{deck_id}', response_model=LocationCommandResult)
def edit_deck(deck_id: UUID, command: EditDeck, user_id: str = Depends(verified_user),
              game: GameRuntime = Depends(game_runtime)):
    return apply_edit(deck_id, command, user_id, deck=True, connect=game.connect, root_unsorted=game.root_unsorted)


@router.get('', response_model=DeckIndexPage)
def deck_index(cursor: str | None = None, user_id: str = Depends(verified_user),
               game: GameRuntime = Depends(game_runtime)):
    with owner_snapshot(game.connect, user_id, game.root_unsorted) as (conn, revision):
        page = deck_page(conn, user_id, revision, cursor, cursor_secret=game.cursor_secret)
        covers = deck_covers(conn, page.counts, game.deck_rules)
        return DeckIndexPage(decks=[DeckIndexEntry(**deck.model_dump(), cover=covers[deck.id]) for deck in page.decks],
                             owner_revision=page.revision, next_cursor=page.next_cursor)


@router.get('/{deck_id}', response_model=DeckView)
def deck_detail(deck_id: UUID, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    with game.connect() as conn, conn.transaction():
        revision, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        deck = require_deck(rows, deck_id)
        return DeckView(deck=node_model(deck, rows), owner_revision=revision,
                        cover_edition_id=read_cover(conn, user_id, deck_id),
                        **deck_list_parts(conn, user_id, deck_id, game.deck_rules))


@router.post('/{deck_id}/deck-list/changes', response_model=DeckListChangeResult)
def change_deck_list(deck_id: UUID, command: ChangeDeckList, user_id: str = Depends(verified_user),
                     game: GameRuntime = Depends(game_runtime)):
    """Set several Deck List lines at once: each change is one line's new total, and 0 removes it. All apply in one
    transaction or none does, and the revision advances once. A revision the list has moved past answers 409
    STALE_DECK_LIST; a new line whose Edition is not in the active catalog answers 422 EDITION_UNAVAILABLE."""
    return apply_deck_list_changes(deck_id, command, user_id, connect=game.connect, root_unsorted=game.root_unsorted,
                                   replayed=as_kept, answer=partial(kept_change, game.deck_rules))


@router.put('/{deck_id}/cover', response_model=DeckCoverResult)
def set_deck_cover(deck_id: UUID, command: SetDeckCover, user_id: str = Depends(verified_user),
                   game: GameRuntime = Depends(game_runtime)):
    """Set the Deck's cover card to one of its Deck List lines, or clear the pick with a null ``edition_id``. A pick other
    than ``expected_edition_id`` answers 409 STALE_DECK_COVER; a card not on the Deck List, 409 COVER_NOT_ON_DECK_LIST."""
    return change_cover(deck_id, command, user_id, connect=game.connect, root_unsorted=game.root_unsorted)
