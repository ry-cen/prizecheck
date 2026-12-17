"""The account's settings as Deck and Want List figures read them: a plain read on the caller's connection, so a game
runtime reads them from its own database. ``app.core.inventory.settings`` serves and changes them for Pokémon."""
from dataclasses import dataclass

from .allocation import WantListCounting


@dataclass(frozen=True)
class Settings:
    want_list_counting: WantListCounting
    # Advances on every settings command; a command names the revision it read.
    revision: int


def read_settings(conn, user_id: str) -> Settings:
    """The account's settings. The owner row must exist: call it after ``owner_and_rows`` or inside ``owner_snapshot``."""
    row = conn.execute('SELECT want_list_counting,settings_revision FROM inventory_owner WHERE user_id=%s',
                       (user_id,)).fetchone()
    return Settings(want_list_counting=row['want_list_counting'], revision=row['settings_revision'])
