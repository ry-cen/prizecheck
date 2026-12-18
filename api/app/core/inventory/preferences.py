"""A collector's display and sort preferences (#793), kept on the account so every signed-in device starts from the same
choices. Game-free: a game names the preferences it keeps (``PreferenceRules``, on its runtime) and serves them here
through ``Capability.PREFERENCES``.

The document is one JSON object per owner and game (migration core/002): each choice the collector has made, by name. A
read answers every preference the game keeps, taking the default for one that is missing or whose stored value is not one
of its values, as the web's ``parsePrefs`` reads browser storage, and ignores names the game doesn't keep.

A write names only the preferences it changes and the revision it read. Each named preference replaces that preference
alone, last writer wins, so a stale revision merges instead of failing and two devices that change different preferences
both keep their change. A first upload (``first_upload``) applies only while the account has no document for the game,
so the first device's stored choices reach a new account once; any later device's upload changes nothing and that device
takes the account's choices.

A read takes no lock.

A write is an owner command like a settings command: authenticated, under the owner row lock, idempotent through
``location_command``. It never touches ``inventory_owner``: the inventory revision and the settings revision stay put and
the inventory Undo cleanup trigger never fires.
"""
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field, StrictBool, StringConstraints

from app.core.game_runtime import GameRuntime, game_runtime, verified_user
from app.core.inventory.preference_rules import PreferenceRules, merge_preferences, read_preferences
from app.core.inventory.location_tree import error, owner_and_rows, owner_snapshot, record_response, replay

router = APIRouter(prefix='/api/settings/preferences', tags=['settings'])

PreferenceName = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=40)]
PreferenceValue = StrictBool | Annotated[str, StringConstraints(strict=True, max_length=40)]


class Preferences(BaseModel):
    # Every preference the game keeps, by name, each one of its values.
    preferences: dict[str, PreferenceValue]
    # Advances on every write that changes a preference; 0 until the first.
    revision: int


class SetPreferences(BaseModel):
    # The preferences this write changes, by name; a name the game doesn't keep is ignored.
    changes: dict[PreferenceName, PreferenceValue] = Field(max_length=20)
    # A device's first upload of what it stored: applies only while the account has no document for the game.
    first_upload: bool = False
    # The revision the device last read. Writes merge rather than compare it, so it serves only the idempotency digest:
    # a replayed key must repeat the whole command, revision included.
    revision: int = Field(ge=0)
    idempotency_key: UUID


def stored_preferences(conn, user_id: str, game: str) -> tuple[dict, int]:
    row = conn.execute('SELECT preferences,revision FROM collector_preferences WHERE owner_id=%s AND game=%s',
                       (user_id, game)).fetchone()
    return (row['preferences'], row['revision']) if row else ({}, 0)


def rules_of(game: GameRuntime) -> PreferenceRules:
    assert game.preferences is not None  # the route is mounted only for a game that keeps preferences
    return game.preferences


@router.get('', response_model=Preferences)
def get_preferences(user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    with owner_snapshot(game.connect, user_id, game.root_unsorted) as (conn, _):
        stored, revision = stored_preferences(conn, user_id, game.game)
        return Preferences(preferences=read_preferences(rules_of(game), stored), revision=revision)


@router.put('', response_model=Preferences)
def set_preferences(command: SetPreferences, user_id: str = Depends(verified_user),
                    game: GameRuntime = Depends(game_runtime)):
    rules = rules_of(game)
    if any(name in rules and not rules[name].allows(value) for name, value in command.changes.items()):
        error(422, 'INVALID_PREFERENCE')
    payload = {'action': 'set_preferences', **command.model_dump(mode='json', exclude={'idempotency_key'})}
    with game.connect() as conn, conn.transaction():
        owner_and_rows(conn, user_id, game.root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key, payload)
        if previous:
            return previous
        stored, revision = stored_preferences(conn, user_id, game.game)
        merged = merge_preferences(rules, stored, command.changes, command.first_upload)
        if merged != stored:
            revision += 1
            conn.execute("""INSERT INTO collector_preferences(owner_id,game,preferences,revision) VALUES (%s,%s,%s,%s)
              ON CONFLICT (owner_id,game) DO UPDATE SET preferences=EXCLUDED.preferences,revision=EXCLUDED.revision""",
                         (user_id, game.game, Jsonb(merged), revision))
        response = Preferences(preferences=read_preferences(rules, merged), revision=revision).model_dump(mode='json')
        record_response(conn, user_id, command.idempotency_key, digest, response)
        return response
