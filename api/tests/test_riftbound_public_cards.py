"""Riftbound's public card file (#1084): what cards.json holds, against what the private routes answer from the same database,
and that a failed or late write never leaves half a file or an older one.

The Catalog and the Decks come from test_riftbound_deck_format_checks. Nothing serves the file yet, so ``public_check`` here
reads it the way the public pages will.
"""
import importlib.util
import itertools
import json
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from uuid import uuid4

import psycopg
import pytest

from app.core.publications.public_projection import ProjectionUnavailable
from app.games.riftbound.formats import catalog_facts, deck_format_checks
from app.games.riftbound.formats.format_evaluator import CardFacts, DeckLine, PrintingNumber, evaluate_format
from app.games.riftbound.formats.reviewed_facts import ReviewedCard
from app.games.riftbound.publications import cards, store
from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import entry  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_deck_format_checks import HELD, UNITS, catalog, check, deck, game, user  # noqa: F401
from test_riftbound_inventory_writes import add, tree
from test_riftbound_migrate import ROOT
from test_riftbound_prices import NEWER, OLDER, shown

DAY = '2026-12-22'
products = itertools.count(9500001)  # apart from the ones the Catalog above was loaded with


@pytest.fixture
def folder(tmp_path, monkeypatch):
    monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', str(tmp_path / 'public'))
    return tmp_path / 'public'


def written(folder):
    cards.write()
    return json.loads((folder / 'cards.json').read_text())


def script(name, *argv):
    spec = importlib.util.spec_from_file_location(name, ROOT / f'scripts/{name}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.main(list(argv))


def query(url, statement, *args):
    with psycopg.connect(url) as conn:
        cursor = conn.execute(statement, args)
        return cursor.fetchall() if cursor.description else None


def refs(url):
    """{Edition id: public reference}"""
    return dict(query(url, 'SELECT id::text,public_ref FROM catalog_edition'))


def public_check(document, url, deck_id):
    """The Standard result of a Deck List from the public file alone, with the owner's reviewed corrections applied."""
    def names(values):
        return None if values is None else frozenset(values)
    facts = {key: CardFacts(card['name'], names(card['card_types']), names(card['domains']), names(card['tags']), card['unique'],
                            tuple(PrintingNumber(*number) for number in card['printings']))
             for key, card in document['cards'].items()}
    for key, reviewed in catalog_facts.reviewed_facts().items():
        if key in facts:
            facts[key] = reviewed.correct(facts[key])
    lines = []
    for edition, ref, quantity in query(url, '''SELECT l.edition_id,e.public_ref,l.quantity FROM deck_list_line l
            JOIN catalog_edition e ON e.id=l.edition_id WHERE l.deck_id=%s ORDER BY l.position''', deck_id):
        printing = document['printings'][document['editions'][ref]['printing_ref']]
        lines.append(DeckLine(edition, quantity, printing['card'], printing['held'] or printing['card'] not in facts))
    result = evaluate_format(lines, facts, deck_format_checks.format_rules('standard'), date.fromisoformat(DAY))
    return result.status, [(i.code, i.reason, i.effect, [str(line) for line in i.lines]) for i in result.issues], list(result.notes)


def private_check(game, user, deck_id):  # noqa: F811
    answer = check(game, user, deck_id, as_of=DAY)
    return answer['status'], [(i['code'], i['reason'], i['effect'], i['lines']) for i in answer['issues']], answer['notes']


@pytest.mark.parametrize('changes,status', [
    ({}, 'legal'), ({UNITS[12]: 3, UNITS[13]: 1}, 'legal'), ({UNITS[12]: 0, 'Called Shot': 1}, 'not_legal'),
    ({UNITS[12]: 0, HELD: 1}, 'unknown')], ids=['legal', 'legal with a sideboard', 'banned card', 'held card'])
def test_the_file_gives_the_private_standard_result(game, user, deck, folder, changes, status):  # noqa: F811
    made = deck(changes)
    private = private_check(game, user, made)
    assert private[0] == status
    assert public_check(written(folder), game.url, made) == private


def test_the_owners_corrections_stay_out_of_the_file_and_still_count(game, user, deck, folder, monkeypatch):  # noqa: F811
    made, name = deck(), UNITS[0].lower()
    assert public_check(written(folder), game.url, made)[0] == 'legal'
    correction = ReviewedCard(name, 'https://example.com', {'domains': frozenset({'Order'})}, {}, date(2026, 12, 1))
    monkeypatch.setattr(catalog_facts, 'reviewed_facts', lambda: {name: correction})
    document, private = written(folder), private_check(game, user, made)
    assert document['cards'][name]['domains'] == ['Fury'] and private[0] == 'not_legal'
    assert public_check(document, game.url, made) == private


def test_a_card_that_left_the_catalog_keeps_its_printing_and_edition_and_has_no_facts(game, user, deck, folder):  # noqa: F811
    made = deck({UNITS[12]: 0, 'Synthetic Gone': 1})
    assert 'synthetic gone' in written(folder)['cards']
    gone = "UPDATE catalog_generation_printing SET tombstoned=%s WHERE display_name='Synthetic Gone'"
    query(game.url, gone, True)
    try:
        document, private = written(folder), private_check(game, user, made)
    finally:
        query(game.url, gone, False)
    assert 'synthetic gone' not in document['cards']
    [(printing, edition)] = query(game.url, '''SELECT p.public_ref,e.public_ref FROM catalog_edition e
        JOIN catalog_printing p ON p.id=e.printing_id JOIN catalog_identity i ON i.id=p.identity_id
        WHERE i.identity_key='synthetic gone' ''')
    assert document['printings'][printing]['card'] == 'synthetic gone'
    assert document['editions'][edition]['printing_ref'] == printing
    assert private[0] == 'unknown' and public_check(document, game.url, made) == private


def test_the_file_tells_an_unknown_fact_from_an_empty_one_and_names_no_finish_it_was_not_given(game, catalog, folder):  # noqa: F811
    document = written(folder)
    field = document['cards']['synthetic field 1']
    assert field == {'name': 'Synthetic Field 1', 'card_types': ['Battlefield'], 'domains': [], 'tags': None, 'unique': False,
                     'printings': [['24819', field['printings'][0][1]]]}
    # Held now: it says nothing about the card, and its number may be wrong.
    assert document['cards'][HELD.lower()] == {'name': HELD, 'card_types': None, 'domains': None, 'tags': None, 'unique': None,
                                               'printings': [['24344', None]]}
    held = document['editions'][refs(game.url)[catalog.editions[HELD]]]
    assert (held['finish'], held['amount']) == ('unspecified', None)
    assert document['printings'][held['printing_ref']] == {'card': HELD.lower(), 'held': True, 'product_id': '9000100'}


@pytest.fixture
def priced(game):  # noqa: F811
    """Adds a card in these finishes whose product has these prices, and returns its Edition ids. Each one is a whole new
    Catalog, as in test_riftbound_prices; the one the other tests use is put back."""
    [(active,)] = query(game.url, 'SELECT active_generation FROM catalog_state')

    def make(finishes, *rows):
        product = next(products)
        _, made = seed(game.url, [(f'Synthetic Card {product}', '001/100', 'syn01', 'Synthetic Set 900', finishes,
                                   {'product': product, 'key': f'synthetic card {product}'})])
        for finish, amount, published in rows:
            query(game.url, '''INSERT INTO riftbound_price(source_id,finish,market_price,seen_at,source_updated_at)
                VALUES (%s,%s,%s,%s,%s)''', str(product), finish, amount, published, published)
        [ids] = made.values()
        return ids['editions']
    yield make
    query(game.url, 'UPDATE catalog_state SET active_generation=%s', active)


def test_every_amount_is_the_private_price_routes_own_and_prices_off_gives_none(game, priced, folder, capsys):  # noqa: F811
    editions = [*priced(('normal', 'foil'), ('normal', '0.07', NEWER), ('foil', '1234.5', NEWER)),
                *priced(('metal',), ('normal', '40', OLDER), ('foil', '60.50', NEWER)),
                *priced(('metal',), ('normal', '40', NEWER), ('foil', '60.5', NEWER)),
                *priced(('normal', 'foil'), ('normal', None, NEWER)), *priced(('unspecified',), ('normal', '1', NEWER))]

    def amounts():
        answers, document, ref = shown(game, *editions), json.loads((folder / 'cards.json').read_text()), refs(game.url)
        public = [document['editions'][ref[edition]]['amount'] for edition in editions]
        assert public == [answer if answer[0].isdigit() else None for answer in answers]
        return public
    cards.write()
    before = json.loads((folder / 'cards.json').read_text())['generation']
    assert amounts() == ['0.07', '1234.5', '60.5', None, None, None, None]
    try:
        assert script('riftbound_prices', 'off') == 0
        assert amounts() == [None] * 7
        assert json.loads((folder / 'cards.json').read_text())['generation'] != before
    finally:
        assert script('riftbound_prices', 'on') == 0
    assert json.loads((folder / 'cards.json').read_text())['generation'] == before


def test_the_picture_switch_changes_the_file_at_once_and_keeps_the_product_ids(game, folder, capsys):  # noqa: F811
    first = written(folder)
    try:
        assert script('riftbound_pictures', 'off') == 0
        off = json.loads((folder / 'cards.json').read_text())
        assert first['pictures'] is True and off['pictures'] is False
        assert off['printings'] == first['printings'] and any(row['product_id'] for row in off['printings'].values())
        # Reading the state writes nothing.
        (folder / 'cards.json').unlink()
        assert script('riftbound_pictures') == script('riftbound_prices') == 0 and not (folder / 'cards.json').exists()
    finally:
        assert script('riftbound_pictures', 'on') == 0
    assert json.loads((folder / 'cards.json').read_text()) == first
    query(game.url, 'DELETE FROM riftbound_picture_setting')
    try:
        assert written(folder)['pictures'] is False  # a missing row reads as off, as it does in the app
    finally:
        assert script('riftbound_pictures', 'on') == 0


@pytest.mark.parametrize('name,setting', [('riftbound_pictures', 'riftbound_picture_setting'), ('riftbound_prices', 'riftbound_price_state')])
def test_a_switch_whose_file_write_fails_says_what_is_still_public(
        game, priced, folder, monkeypatch, capsys, name, setting):  # noqa: F811
    priced(('normal',), ('normal', '5', NEWER))
    written(folder)
    whole, real = (folder / 'cards.json').read_bytes(), store.os.replace

    def full(source, target):
        raise OSError('synthetic')
    try:
        monkeypatch.setattr(store.os, 'replace', full)
        capsys.readouterr()
        assert script(name, 'off') == 1
        out = capsys.readouterr().out
        assert out.startswith('off\n') and 'public pages still show the old state; run this again' in out
        assert query(game.url, f'SELECT enabled FROM {setting}') == [(False,)]
        assert (folder / 'cards.json').read_bytes() == whole
        assert sorted(path.name for path in folder.iterdir()) == ['cards.json', 'cards.lock']
        monkeypatch.setattr(store.os, 'replace', real)
        assert script(name, 'off') == 0 and (folder / 'cards.json').read_bytes() != whole
    finally:
        monkeypatch.setattr(store.os, 'replace', real)
        script(name, 'on')
    assert (folder / 'cards.json').read_bytes() == whole


@pytest.mark.parametrize('value', [None, ''], ids=['unset', 'empty'])
def test_without_a_public_folder_the_switches_work_as_before(game, monkeypatch, tmp_path, capsys, value):  # noqa: F811
    monkeypatch.chdir(tmp_path)  # an empty setting must not come to mean the current directory
    if value is None:
        monkeypatch.delenv('RIFTBOUND_PUBLIC_DIR', raising=False)
    else:
        monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', value)
    assert (script('riftbound_pictures', 'off'), script('riftbound_pictures', 'on'), script('riftbound_prices', 'on')) == (0, 0, 0)
    assert capsys.readouterr().out.splitlines()[:3] == ['off', 'on', 'on']
    with pytest.raises(ProjectionUnavailable):
        cards.write()
    assert list(tmp_path.iterdir()) == []


def test_two_writers_at_once_leave_the_newer_data(game, folder, monkeypatch, capsys):  # noqa: F811
    """The first writer has read the database and not yet replaced the file when the setting changes and a second one starts."""
    reached, go, real = threading.Event(), threading.Event(), store.replace_file

    def held(path, text):
        if not reached.is_set():
            reached.set()
            assert go.wait(30)
        real(path, text)
    monkeypatch.setattr(cards, 'replace_file', held)
    try:
        with ThreadPoolExecutor(2) as pool:
            older = pool.submit(cards.write)
            assert reached.wait(30)
            query(game.url, 'UPDATE riftbound_picture_setting SET enabled=false')
            newer = pool.submit(cards.write)
            with pytest.raises(TimeoutError):  # the lock comes before the read, so it can't overtake the first
                newer.result(1)
            go.set()
            assert (older.result(30)['pictures'], newer.result(30)['pictures']) == (True, False)
        assert json.loads((folder / 'cards.json').read_text())['pictures'] is False
    finally:
        go.set()
        query(game.url, 'UPDATE riftbound_picture_setting SET enabled=true')


def test_the_file_has_only_the_named_fields_and_nothing_private(game, user, deck, folder, catalog):  # noqa: F811
    query(game.url, "INSERT INTO inventory_owner(user_id) VALUES (%s) ON CONFLICT DO NOTHING", user)
    unsorted = tree(game, user)['Unsorted']['id']
    assert add(game, user, unsorted, [(catalog.editions[UNITS[0]], 2)]).status_code == 200
    planted = {name: f'planted-{name}-{uuid4().hex[:8]}' for name in ('location', 'deck', 'title', 'name')}
    query(game.url, 'UPDATE collector_profile SET display_name=%s WHERE user_id=%s', planted['name'], user)
    private = {user, deck(), *planted.values()}
    query(game.url, "INSERT INTO location(id,owner_id,name,kind) VALUES (gen_random_uuid(),%s,%s,'storage_leaf')", user, planted['location'])
    query(game.url, "INSERT INTO location(id,owner_id,name,kind) VALUES (gen_random_uuid(),%s,%s,'deck')", user, planted['deck'])
    query(game.url, 'INSERT INTO deck_publication(token,owner_id,title) VALUES (%s,%s,%s)', 'T' * 32, user, planted['title'])
    handles = query(game.url, 'SELECT handle FROM collector_profile WHERE user_id=%s', user)
    private.update(['T' * 32], (handle for handle, in handles))
    document = written(folder)
    text = (folder / 'cards.json').read_text()
    assert not {value for value in private if value in text}
    assert not re.search(r'[0-9a-f]{8}-?[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', text)
    for table in ('catalog_identity', 'catalog_printing', 'catalog_edition', 'location'):
        assert not [key for key, in query(game.url, f"SELECT replace(id::text,'-','') FROM {table}") if key in text], table
    assert document.keys() == {'format', 'generation', 'enabled', 'pictures', 'cards', 'printings', 'editions'}
    assert document['format'] == 1 and document['enabled'] is False
    for part, fields in (('cards', {'name', 'card_types', 'domains', 'tags', 'unique', 'printings'}),
                         ('printings', {'card', 'held', 'product_id'}), ('editions', {'printing_ref', 'finish', 'amount'})):
        assert document[part] and all(row.keys() == fields for row in document[part].values()), part


def test_a_missing_publishing_row_reads_as_off(game, folder):  # noqa: F811
    query(game.url, 'UPDATE riftbound_publishing_setting SET enabled=true')
    try:
        assert written(folder)['enabled'] is True
        query(game.url, 'DELETE FROM riftbound_publishing_setting')
        assert written(folder)['enabled'] is False
    finally:
        query(game.url, 'DELETE FROM riftbound_publishing_setting')
        query(game.url, 'INSERT INTO riftbound_publishing_setting DEFAULT VALUES')
