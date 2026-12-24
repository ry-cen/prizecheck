"""The preferences a game keeps for a collector (#793), and how a stored document reads and takes a write. Pure; the routes
are ``app.core.inventory.preferences``."""
from collections.abc import Mapping
from dataclasses import dataclass


@dataclass(frozen=True)
class Choice:
    """One preference a game keeps: its default and every value it may take."""
    default: str | bool
    values: tuple[str | bool, ...]

    def allows(self, value: object) -> bool:
        # By type too: True must never stand for 1, nor 'true' for True.
        return any(type(value) is type(option) and value == option for option in self.values)


PreferenceRules = Mapping[str, Choice]

ON_OFF = Choice(False, (False, True))
CARD_SIZE = Choice('small', ('small', 'medium'))
LAYOUT = Choice('spread', ('spread', 'piles'))


def read_preferences(rules: PreferenceRules, stored: Mapping[str, object]) -> dict[str, str | bool]:
    return {name: stored[name] if choice.allows(stored.get(name)) else choice.default for name, choice in rules.items()}


def merge_preferences(rules: PreferenceRules, stored: Mapping[str, object], changes: Mapping[str, object],
                      first_upload: bool) -> dict[str, object]:
    """The stored document with ``changes`` applied: each kept name replaces that preference. A first upload applies only
    to an account with no document yet; once any device has written, the account wins and the upload changes nothing.
    Names the game doesn't keep, stored by a newer release, stay."""
    if first_upload and stored:
        return dict(stored)
    return {**stored, **{name: value for name, value in changes.items() if name in rules}}
