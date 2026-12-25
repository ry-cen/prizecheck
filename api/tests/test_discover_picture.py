"""The featured card of a Discover summary: the best card with art, found without looking up art no one sees."""
import random
from types import SimpleNamespace

from app.main import app  # noqa: F401
from app.games.pokemon.catalog.card_attributes import UNKNOWN, CardAttributes
from app.games.pokemon.publications import discovery

POKEMON = {field: None for field in UNKNOWN.__dataclass_fields__} | {'card_kind': 'pokemon'}


def deck(rows):
    """Rows as ``(name, quantity, kind, has art)``: kind is ``rule``, ``pokemon``, ``trainer`` or None (no facts)."""
    facts = {name: SimpleNamespace(attributes=CardAttributes(**POKEMON | {
        'card_kind': 'trainer' if kind == 'trainer' else 'pokemon', 'rule_box': kind == 'rule'}))
        for name, _, kind, _ in rows if kind}
    active = SimpleNamespace(rows=tuple(SimpleNamespace(
        name=name, quantity=quantity, printing_ref=name, edition_ref=None, variant={}, set_id='sv1',
        collector_number='1', image_url=f'{name}.webp' if art else None) for name, quantity, _, art in rows))
    return active, facts


def looked_up(monkeypatch):
    seen = []

    def images(ref, printing_ref, descriptor, direct, *args, **kwargs):
        seen.append(printing_ref)
        return direct, None
    monkeypatch.setattr(discovery, 'public_images', images)
    return seen


def expected(rows):
    """The rule itself, over every row: a rule-box Pokémon, else a Pokémon, with the most copies, else the first card."""
    pictured = [row for row in rows if row[3]]
    for kinds in (('rule',), ('rule', 'pokemon')):
        group = [row for row in pictured if row[2] in kinds]
        if group:
            return max(group, key=lambda row: row[1])[0]  # max keeps the first of equal quantities
    return pictured[0][0] if pictured else None


def test_only_the_featured_card_is_looked_up(monkeypatch):
    seen = looked_up(monkeypatch)
    rows = [('Energy', 20, None, True), ('Bulbasaur', 4, 'pokemon', True), ('Sprout ex', 2, 'rule', True)]
    assert discovery.featured(*deck(rows)) == ('Sprout ex.webp', 'Sprout ex', 'Sprout ex')
    assert seen == ['Sprout ex']


def test_a_deck_without_art_looks_each_card_up_once_and_features_none(monkeypatch):
    seen = looked_up(monkeypatch)
    rows = [('Energy', 20, None, False), ('Bulbasaur', 4, 'pokemon', False), ('Sprout ex', 2, 'rule', False)]
    assert discovery.featured(*deck(rows)) == (None, None, None)
    assert sorted(seen) == ['Bulbasaur', 'Energy', 'Sprout ex']


def test_the_featured_card_follows_the_rule_for_any_deck(monkeypatch):
    looked_up(monkeypatch)
    pick = random.Random(7)
    for _ in range(500):
        rows = [(f'Card {n}', pick.randint(1, 4), pick.choice(('rule', 'pokemon', 'trainer', None)), pick.random() < .6)
                for n in range(pick.randint(0, 8))]
        assert discovery.featured(*deck(rows))[1] == expected(rows), rows
