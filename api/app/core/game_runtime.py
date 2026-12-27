"""What one game's API supplies to the shared core: its database, sign-in check, cursor key, request counter, the core
capabilities it serves, what its Location commands may do to the root Unsorted, how its Collection Import reads and
matches, what its Decks know about a card, how its Decklist Import reads and matches a pasted list, which preferences it
keeps for a collector, and where its Published Decks are public. An app binds one runtime on ``app.state``; core handlers resolve it per request and never import an
entry's globals. An app with no runtime fails closed (500) before any database is opened."""
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from fastapi import Header, Request

from app.core.decks.deck_rules import DeckRules
from app.core.decks.decklist_rules import DecklistRules
from app.core.imports.collection_draft import CollectionImportRules
from app.core.inventory.preference_rules import PreferenceRules
from app.core.ops.operation_counts import OperationCounter


class Capability(StrEnum):
    """A group of core routes a game serves. ``app.core.inventory.capabilities.ROUTES`` names each group's routes."""
    COLLECTION_READS = 'collection_reads'
    LOCATION_TREE_READ = 'location_tree_read'
    COLLECTION_WRITES = 'collection_writes'
    LOCATION_COMMANDS = 'location_commands'
    DECKS = 'decks'
    DECK_PICK_LIST = 'deck_pick_list'
    COLLECTION_IMPORT = 'collection_import'
    DECKLIST = 'decklist'
    PREFERENCES = 'preferences'
    ACCOUNT_SETTINGS = 'account_settings'


class RootUnsorted(StrEnum):
    """What Location commands may do to the collector's root Unsorted, the top-level Storage Leaf named Unsorted."""
    MANAGEABLE = 'manageable'  # renamed, moved or deleted once empty, and given child Locations
    FIXED = 'fixed'  # never renamed, moved, deleted or given child Locations; no game uses it


@dataclass(frozen=True)
class GameRuntime:
    game: str  # 'pokemon' | 'riftbound'
    connect: Callable[..., Any]  # psycopg factory: connect(**options)
    verify: Callable[[Request, str | None, str | None, str | None], Awaitable[str]]
    cursor_secret: Callable[[], bytes]  # resolved lazily, at sign/verify time only
    counter: OperationCounter
    capabilities: frozenset[Capability]
    root_unsorted: RootUnsorted
    # The game's Collection Import rules, read at request time so a game's import modules may import its runtime; None
    # exactly when the game doesn't serve Capability.COLLECTION_IMPORT.
    collection_import: Callable[[], CollectionImportRules] | None = None
    # What the game's Catalog knows about a Deck's cards; None exactly when the game doesn't serve Capability.DECKS.
    deck_rules: DeckRules | None = None
    # The game's Decklist Import and text export rules, read at request time; None exactly when the game doesn't serve
    # Capability.DECKLIST.
    decklist: Callable[[], DecklistRules] | None = None
    # The display and sort preferences a collector's devices share; None exactly when the game doesn't serve
    # Capability.PREFERENCES.
    preferences: PreferenceRules | None = None
    # Opens the game's public store of Published Decks, so deleting a Deck can unpublish it; None while the game can't
    # publish.
    public_store: Callable[[], Any] | None = None

    def __post_init__(self):
        if (Capability.COLLECTION_IMPORT in self.capabilities) != (self.collection_import is not None):
            raise ValueError('a game serves Collection Import exactly when it supplies its rules')
        if (Capability.DECKS in self.capabilities) != (self.deck_rules is not None):
            raise ValueError('a game serves Decks exactly when it supplies their rules')
        if (Capability.DECKLIST in self.capabilities) != (self.decklist is not None):
            raise ValueError('a game serves Decklist Import exactly when it supplies its rules')
        if (Capability.PREFERENCES in self.capabilities) != (self.preferences is not None):
            raise ValueError('a game serves preferences exactly when it names them')


def runtime_of(request: Request) -> GameRuntime:
    runtime = getattr(request.app.state, 'game_runtime', None)
    if runtime is None:
        raise RuntimeError('no game runtime is bound to this app')  # fail closed: 500, no database touched
    return runtime


async def game_runtime(request: Request) -> GameRuntime:
    return runtime_of(request)


async def verified_user(
    request: Request,
    x_internal_user: str | None = Header(default=None),
    x_internal_time: str | None = Header(default=None),
    x_internal_signature: str | None = Header(default=None),
) -> str:
    """The user id this app's runtime verifies from the gateway's signed headers, or 401."""
    return await runtime_of(request).verify(request, x_internal_user, x_internal_time, x_internal_signature)
