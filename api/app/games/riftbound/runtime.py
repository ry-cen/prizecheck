"""Riftbound's runtime: its own database, gateway key and request counter.

The cursor key is derived from the gateway key with a fixed label, so a cursor signed here never verifies under
Pokémon's key, even if an operator configures both games with the same secret. Its app mounts the core routes of the
capabilities declared here (app.games.riftbound.app). Its root Unsorted is fixed: no Location command renames, moves or
deletes it or gives it child Locations. Its Collection Import reads a file by its header or a pasted card list
(app.games.riftbound.imports.collection_import); its Decklist Import reads a pasted deck list with the same matcher
(app.games.riftbound.imports.decklist).
"""
import hashlib
import hmac
import os

from app.core.game_runtime import Capability, GameRuntime, RootUnsorted
from app.core.inventory.preference_rules import CARD_SIZE, LAYOUT, ON_OFF
from app.core.ops.operation_counts import OperationCounter
from app.games.riftbound import db as rb_db, identity as rb_identity
from app.games.riftbound.deck_rules import RIFTBOUND_DECK_RULES
from app.games.riftbound.imports.collection_import import RIFTBOUND_IMPORT
from app.games.riftbound.imports.decklist import RIFTBOUND_DECKLIST_RULES

CURSOR_LABEL = b'prizecheck riftbound inventory cursor v1'

RIFTBOUND = GameRuntime(
    game='riftbound',
    connect=lambda **options: rb_db.connect(**options),
    verify=lambda request, user, stamp, signature: rb_identity.verified_user(request, user, stamp, signature),
    cursor_secret=lambda: hmac.new(os.environ[rb_identity.SECRET_ENV].encode(), CURSOR_LABEL, hashlib.sha256).digest(),
    counter=OperationCounter(),
    capabilities=frozenset({Capability.COLLECTION_READS, Capability.LOCATION_TREE_READ, Capability.COLLECTION_WRITES,
                            Capability.LOCATION_COMMANDS, Capability.DECKS, Capability.WANT_LIST,
                            Capability.DECK_PICK_LIST, Capability.COLLECTION_IMPORT, Capability.DECKLIST,
                            Capability.PREFERENCES, Capability.ACCOUNT_SETTINGS}),
    # CONTEXT.md "Unsorted", as an implementation hypothesis until the owner decides (#683, O3).
    root_unsorted=RootUnsorted.FIXED,
    collection_import=lambda: RIFTBOUND_IMPORT,
    deck_rules=RIFTBOUND_DECK_RULES,
    decklist=lambda: RIFTBOUND_DECKLIST_RULES,
    # Collection's display choices (#793). Its sort lives in the address.
    preferences={'layout': LAYOUT, 'card_size': CARD_SIZE, 'names': ON_OFF},
)
