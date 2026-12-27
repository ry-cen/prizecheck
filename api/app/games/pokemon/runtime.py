"""Pokémon's runtime: its own database, gateway key and cursor key, and the process-wide request counter.

Pokémon mounts its routers itself, in their historical order (app.games.pokemon.app); it serves every core capability but
the game-free Decklist Import and text export (its own deck_import reviews and creates with a Target Format, owned copies
and prices), and a test checks that each declared capability's routes are among them."""
import os
from typing import get_args

from app import db, identity
from app.core.game_runtime import Capability, GameRuntime, RootUnsorted
from app.core.inventory.collection import HoldingSort
from app.core.inventory.preference_rules import CARD_SIZE, LAYOUT, ON_OFF, Choice
from app.core.ops import operation_counts
from app.games.pokemon.decks.line_display import POKEMON_DECK_RULES
from app.games.pokemon.publications.store import public_projection_store


def collection_import():
    """Pokémon's Collection Import rules, imported on first use: its matcher reaches Catalog browse, which imports this
    module."""
    from app.games.pokemon.imports.collection_import import POKEMON_IMPORT
    return POKEMON_IMPORT


# db and identity are read at call time, so a patched app.db.connect still reaches core handlers.
POKEMON = GameRuntime(
    game='pokemon',
    connect=lambda **options: db.connect(**options),
    verify=lambda request, user, stamp, signature: identity.verified_user(request, user, stamp, signature),
    cursor_secret=lambda: os.environ['INTERNAL_AUTH_SECRET'].encode(),
    counter=operation_counts.counter,
    capabilities=frozenset(Capability) - {Capability.DECKLIST},
    root_unsorted=RootUnsorted.MANAGEABLE,
    collection_import=collection_import,
    deck_rules=POKEMON_DECK_RULES,
    # Collection's sort and display choices (#793). Its filters stay on each device.
    preferences={'sort': Choice('name-asc', get_args(HoldingSort)), 'layout': LAYOUT, 'card_size': CARD_SIZE,
                 'names': ON_OFF, 'prices': ON_OFF},
    public_store=public_projection_store,
)
