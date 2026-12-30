"""What anyone may read of a Published Riftbound Deck (#1086), through the real routes with no identity and no database: that the
answers follow today's cards, rules and switches, and that they hold the listed fields and nothing private.

The Decks are published by the real commands (test_riftbound_publications.py). The gateway's part, which lets these routes through
without a session, is tested in auth/tests/riftbound-gateway.test.ts and auth/tests/public-reads.test.ts.
"""
import json
import logging
import os
import time
from dataclasses import replace
from datetime import date, datetime, timezone

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.core.publications import active_snapshot
from app.games.riftbound import db
from app.games.riftbound.formats.reviewed_facts import ReviewedCard
from app.games.riftbound.publications import cards as card_file, public_cards, public_deck, store
from riftbound_format_rules_sample import RULES
from test_riftbound_catalog_read_api import RB_SECRET, entry, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_deck_format_checks import DISCLAIMER, LEGAL, UNITS, deck, game, user  # noqa: F401
from test_riftbound_inventory_writes import create as create_location, ok
from test_riftbound_prices import NEWER
from test_riftbound_publications import (NUMBERS, by_deck, by_token, catalog, expected_cards, failing, folder,  # noqa: F401
                                         publish, query, republish, revoke, show, stored, switch)

NOT_FOUND = (404, {'detail': {'code': 'PUBLISHED_DECK_NOT_FOUND'}})
CHANGED = (409, {'detail': {'code': 'PUBLISHED_DECK_CHANGED'}})
UNAVAILABLE = (503, {'detail': {'code': 'PUBLIC_PROJECTION_UNAVAILABLE'}})
PICTURE = 'https://tcgplayer-cdn.tcgplayer.com/product/{}_{}w.jpg'


@pytest.fixture(autouse=True)
def rules(monkeypatch):
    monkeypatch.setattr(public_deck, 'format_rules', {'standard': RULES}.__getitem__)


@pytest.fixture
def published(game, user, deck, folder):  # noqa: F811
    """Publishes a legal Deck and returns its link token."""
    def make():
        token = ok(publish(game, user, deck()))['token']
        card_file.write()
        return token
    return make


@pytest.fixture
def no_database(monkeypatch):
    """Every database connection fails from here on, however it is opened."""
    def refuse():
        def connect(*_, **__):
            raise AssertionError('a public route opened a database')
        monkeypatch.setenv('RIFTBOUND_DATABASE_URL', 'postgresql://unused.invalid/none')
        monkeypatch.setattr(psycopg, 'connect', connect)
        monkeypatch.setattr(psycopg.Connection, 'connect', connect)
        monkeypatch.setattr(db.reuse, 'connect', connect)
    return refuse


def read(game, path):  # noqa: F811
    """As the gateway asks: no identity, and the path its backend reads."""
    return game.http.get(f'/api/public/{path}', follow_redirects=False)


def answer(response):
    return response.status_code, response.json()


def paths(token, printing_ref, version=1):
    return [f'decks/{token}', f'decks/{token}/versions/{version}/format-checks', f'decks/{token}/versions/{version}/cost',
            f'art/{printing_ref}/small', f'art/{printing_ref}/large']


def first_printing(folder, token):  # noqa: F811
    return stored(folder)[token]['snapshot']['cards'][0]['printing_ref']


def edit(path, change):
    """Replace a public file, as its writer does."""
    document = json.loads(path.read_text())
    change(document)
    store.replace_file(path, json.dumps(document))


def result(game, token):  # noqa: F811
    return ok(read(game, f'decks/{token}/versions/1/format-checks'))


def test_every_route_answers_with_exactly_the_listed_fields_and_no_database(
        game, published, folder, no_database):  # noqa: F811
    for name, finish, amount in ((UNITS[0], 'normal', '0.07'), (UNITS[1], 'foil', '1234.5')):
        query(game.url, '''INSERT INTO riftbound_price(source_id,finish,market_price,seen_at,source_updated_at)
            VALUES (%s,%s,%s,%s,%s)''', str(9000000 + NUMBERS[name]), finish, amount, NEWER, NEWER)
    try:
        token = published()
    finally:
        query(game.url, 'DELETE FROM riftbound_price')
    snapshot, cards = stored(folder)[token]['snapshot'], expected_cards(game.url, LEGAL)
    digest = active_snapshot.snapshot_digest(snapshot)
    no_database()

    response = read(game, f'decks/{token}')
    assert ok(response) == {
        'game': 'riftbound', 'title': 'Public deck', 'version': 1, 'published_at': snapshot['published_at'],
        'target_format': 'standard', 'total': '56',
        'cards': [{**card, 'image_url': f"/api/riftbound/public/art/{card['printing_ref']}/small",
                   'large_image_url': f"/api/riftbound/public/art/{card['printing_ref']}/large"} for card in cards]}
    assert (response.headers['cache-control'], response.headers['x-robots-tag']) == ('no-store', 'noindex, nofollow')

    days = [datetime.now(timezone.utc).date().isoformat()]
    legal = read(game, f'decks/{token}/versions/1/format-checks')
    days.append(datetime.now(timezone.utc).date().isoformat())  # midnight may pass meanwhile
    assert ok(legal) == {'version': 1, 'digest': digest, 'format': 'standard', 'status': 'legal', 'issues': [], 'notes': [],
                         'evaluated_on': legal.json()['evaluated_on'], 'disclaimer': DISCLAIMER}
    assert legal.json()['evaluated_on'] in days
    assert legal.headers['x-robots-tag'] == 'noindex, nofollow'

    priced = {UNITS[0]: ('0.07', '$0.07'), UNITS[1]: ('1234.5', '$1,234.50')}
    cost = read(game, f'decks/{token}/versions/1/cost')
    assert ok(cost) == {
        'version': 1, 'digest': digest, 'status': 'priced', 'reason': None, 'amount': '3703.71', 'display_amount': '$3,703.71',
        'currency': 'USD', 'total_copies': '56', 'priced_copies': '6',
        'editions': [{'edition_ref': card['edition_ref'], 'status': 'quote' if card['name'] in priced else 'unavailable',
                      **dict(zip(('amount', 'display_amount'), priced.get(card['name'], (None, None))))} for card in cards]}
    assert cost.headers['x-robots-tag'] == 'noindex, nofollow'

    for size, width in (('small', 200), ('large', 400)):
        picture = read(game, f"art/{cards[0]['printing_ref']}/{size}")
        assert (picture.status_code, picture.headers['location'], picture.headers['cache-control'], picture.content) == (
            302, PICTURE.format(9000000 + NUMBERS[cards[0]['name']], width), 'public, max-age=300', b'')


def test_nothing_private_is_in_any_answer_or_either_file(game, user, deck, folder, no_database):  # noqa: F811
    made = deck()
    shelf = ok(create_location(game, user, 'Planted shelf'), 201)['location']['id']
    query(game.url, "UPDATE location SET name='Planted deck name' WHERE id=%s", made)
    query(game.url, '''UPDATE collector_profile SET handle='planted_handle',handle_key='planted_handle',
        display_name='Planted Person' WHERE user_id=%s''', user)
    token = ok(publish(game, user, made))['token']
    card_file.write()
    ids = [row['id'] for row in query(game.url, '''SELECT id::text FROM catalog_edition
        UNION SELECT id::text FROM catalog_printing UNION SELECT id::text FROM catalog_identity
        UNION SELECT id::text FROM catalog_generation UNION SELECT id::text FROM location''')]
    assert {made, shelf} < set(ids)
    no_database()
    texts = [(folder / name).read_text() for name in ('current.json', 'cards.json')]
    for path in [*paths(token, first_printing(folder, token)), f"decks/{'A' * 32}", f'decks/{token}/versions/2/cost']:
        response = read(game, path)
        texts.append(response.text + str(response.headers))
    for text in texts:
        assert not [value for value in (user, 'planted', *ids) if value.lower() in text.lower()]


def test_no_link_is_in_the_request_log(game, published, folder):  # noqa: F811
    token = published()
    lines, handler = [], logging.Handler()
    handler.emit = lambda record: lines.append(record.getMessage())
    logging.getLogger('app.requests').addHandler(handler)
    try:
        for path in [*paths(token, first_printing(folder, token)), f'decks/{token}/versions/1/other', f'{token}']:
            read(game, path)
    finally:
        logging.getLogger('app.requests').removeHandler(handler)
    assert [json.loads(line)['route'] for line in lines] == [
        'GET /api/public/decks/{token}', 'GET /api/public/decks/{token}/versions/{version}/format-checks',
        'GET /api/public/decks/{token}/versions/{version}/cost', *['GET /api/public/art/{printing_ref}/{size}'] * 2,
        '(no route)', '(no route)']
    assert token not in ''.join(lines)


def test_the_owners_corrections_reach_the_cards_and_the_result(game, published, folder, monkeypatch):  # noqa: F811
    token, name = published(), UNITS[0].lower()

    def shown():
        [card] = [card for card in ok(read(game, f'decks/{token}'))['cards'] if card['name'] == UNITS[0]]
        return card['card_types'], card['domains']
    assert shown() == (['Unit'], ['Fury'])
    corrections = {name: ReviewedCard(name, 'https://example.com', {'domains': frozenset({'Order', 'Body'})}, {},
                                      date(2026, 12, 1))}
    monkeypatch.setattr(public_cards, 'reviewed_facts', lambda: corrections)
    card_file.write()
    assert json.loads((folder / 'cards.json').read_text())['cards'][name]['domains'] == ['Fury']
    assert shown() == (['Unit'], ['Body', 'Order'])
    assert result(game, token)['status'] == 'not_legal'
    corrections[name] = replace(corrections[name], facts={'card_types': frozenset({'Champion Unit'}), 'domains': frozenset()})
    assert shown() == (['Champion Unit'], [])
    assert stored(folder)[token]['snapshot']['cards'][2]['domains'] == ['Fury']


def test_a_new_ban_changes_the_result_and_names_the_card_by_its_public_reference(
        game, published, folder, monkeypatch):  # noqa: F811
    token = published()
    before = (folder / 'current.json').read_bytes()
    assert result(game, token)['status'] == 'legal'
    ban = replace(RULES.bans['called shot'], name=UNITS[0], identity_key=UNITS[0].lower())
    banning = replace(RULES, bans={**RULES.bans, ban.identity_key: ban})
    monkeypatch.setattr(public_deck, 'format_rules', {'standard': banning}.__getitem__)
    banned = result(game, token)
    [ref] = [card['edition_ref'] for card in expected_cards(game.url, LEGAL) if card['name'] == UNITS[0]]
    assert banned['status'] == 'not_legal'
    assert [(issue['code'], issue['kind'], issue['effect'], issue['lines']) for issue in banned['issues']] == [
        ('banned', 'card', 'not_legal', [ref])]
    assert set(banned['issues'][0]) == {'code', 'reason', 'kind', 'effect', 'lines'}
    assert (folder / 'current.json').read_bytes() == before


@pytest.mark.parametrize('case', ['held', 'left the Catalog', 'not in the file'])
def test_a_card_nothing_is_known_about_makes_the_result_unknown(game, published, folder, case):  # noqa: F811
    token = published()
    [card] = [card for card in stored(folder)[token]['snapshot']['cards'] if card['name'] == UNITS[0]]

    def forget(document):
        if case == 'held':
            document['printings'][card['printing_ref']]['held'] = True
        elif case == 'left the Catalog':
            del document['cards'][UNITS[0].lower()]
        else:
            del document['printings'][card['printing_ref']], document['editions'][card['edition_ref']]
    edit(folder / 'cards.json', forget)
    unknown = result(game, token)
    assert unknown['status'] == 'unknown'
    assert [card['edition_ref']] in [issue['lines'] for issue in unknown['issues'] if issue['code'] == 'card_unknown']
    pictures = [shown['image_url'] for shown in ok(read(game, f'decks/{token}'))['cards'] if shown['name'] == UNITS[0]]
    assert (pictures == [None]) is (case == 'not in the file')
    assert ok(read(game, f'decks/{token}/versions/1/cost'))['status'] == 'no_quotes'


def test_a_field_from_a_newer_release_is_ignored_and_never_returned(game, published, folder):  # noqa: F811
    token = published()
    before = ok(read(game, f'decks/{token}'))

    def add_fields(document):
        snapshot = document['decks'][token]['snapshot']
        snapshot['later'] = 'planted'
        snapshot['cards'][0]['later'] = 'planted'
    edit(folder / 'current.json', add_fields)
    edit(folder / 'cards.json', lambda document: document.update(later='planted'))
    assert ok(read(game, f'decks/{token}')) == before
    for path in paths(token, before['cards'][0]['printing_ref']):
        response = read(game, path)
        assert response.status_code in (200, 302) and 'planted' not in response.text


def test_with_publishing_off_every_route_answers_404_from_the_next_request(game, published, folder):  # noqa: F811
    token = published()
    every = [*paths(token, first_printing(folder, token)), f'decks/{token}/versions/1/cost?x=1', f'decks/{token}?x=1',
             'decks/x', 'decks/x/versions/x/cost', 'art/x/x']
    switch(game.url, False)
    card_file.write()
    assert [answer(read(game, path)) for path in every] == [NOT_FOUND] * len(every)
    (folder / 'current.json').write_text('{')  # nor does an outage of the store show through
    assert [answer(read(game, path)) for path in every] == [NOT_FOUND] * len(every)


def test_a_publish_that_lands_after_the_switch_off_is_not_shown(game, user, deck, folder, monkeypatch):  # noqa: F811
    """The publish was accepted while publishing was on, and its file write failed. Publishing is turned off, and then a
    take-down, which always works, delivers it."""
    other = ok(publish(game, user, deck()))['token']
    late = deck()
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', failing)
        assert publish(game, user, late).status_code == 503
    switch(game.url, False)
    card_file.write()
    ok(revoke(game, user, by_token(other)))
    [token] = stored(folder)
    every = paths(token, first_printing(folder, token))
    assert [answer(read(game, path)) for path in every] == [NOT_FOUND] * len(every)
    switch(game.url, True)
    card_file.write()
    assert [read(game, path).status_code for path in every] == [200, 200, 200, 302, 302]


def test_an_unknown_a_malformed_and_a_revoked_link_answer_alike(game, user, published, folder):  # noqa: F811
    token = published()
    ok(revoke(game, user, by_token(token)))
    def headers(response):  # the gateway keeps the route's name to itself
        return str(sorted((name, value) for name, value in response.headers.items() if name != 'x-prizecheck-route'))
    answers = {(response.status_code, response.content, headers(response))
               for link in (token, 'A' * 32, 'short', 'A' * 33, '%20' * 32, 'A' * 5000)
               for response in [read(game, path) for path in paths(link, 'x')[:3]]}
    assert [(status, json.loads(body)) for status, body, _ in answers] == [NOT_FOUND]
    assert answer(read(game, f"decks/{'A' * 32}/versions/01/cost")) == NOT_FOUND


def test_another_version_or_a_change_between_two_reads_answers_409(game, user, deck, folder, monkeypatch):  # noqa: F811
    made = deck()
    token = ok(publish(game, user, made))['token']
    card_file.write()
    ok(republish(game, user, made, 'Second'))
    assert [answer(read(game, path)) for path in paths(token, 'x', 1)[1:3]] == [CHANGED] * 2
    assert [read(game, path).status_code for path in paths(token, 'x', 2)[:3]] == [200] * 3
    assert ok(read(game, f'decks/{token}'))['title'] == 'Second'

    real = active_snapshot.SnapshotReader.revalidate
    for change, expected in ((lambda made: republish(game, user, made, 'Third'), CHANGED),
                             (lambda made: revoke(game, user, by_deck(made)), NOT_FOUND)):
        for path in ('format-checks', 'cost'):
            made = deck()
            token, pending = ok(publish(game, user, made))['token'], [made]
            card_file.write()

            def meanwhile(self, active, *, deadline):
                if pending:
                    ok(change(pending.pop()))
                return real(self, active, deadline=deadline)
            monkeypatch.setattr(active_snapshot.SnapshotReader, 'revalidate', meanwhile)
            assert answer(read(game, f'decks/{token}/versions/1/{path}')) == expected
            assert not pending


def test_the_result_and_the_cost_take_no_query(game, published):  # noqa: F811
    token = published()
    for path in ('format-checks?as_of=2026-12-22', 'cost?x=1'):
        assert answer(read(game, f'decks/{token}/versions/1/{path}')) == (422, {'detail': {'code': 'INVALID_REQUEST'}})


def test_a_deck_that_cannot_be_read_in_time_has_a_cost_with_no_figures(game, published, monkeypatch):  # noqa: F811
    token = published()
    monkeypatch.setattr(public_deck, 'HARD_SECONDS', 0)
    assert ok(read(game, f'decks/{token}/versions/1/cost')) == {
        'version': 1, 'digest': None, 'status': 'incomplete', 'reason': 'deadline', 'amount': None, 'display_amount': None,
        'currency': 'USD', 'total_copies': None, 'priced_copies': None, 'editions': []}


def test_the_costs_three_seconds_include_reading_the_card_file(game, published, monkeypatch):  # noqa: F811
    token, read_cards = published(), public_deck.read_cards
    monkeypatch.setattr(public_deck, 'HARD_SECONDS', 0.2)
    monkeypatch.setattr(public_deck, 'read_cards', lambda: time.sleep(0.3) or read_cards())
    late = ok(read(game, f'decks/{token}/versions/1/cost'))
    assert (late['status'], late['reason']) == ('incomplete', 'deadline')


def test_pictures_follow_their_switch_and_only_a_product_id_makes_an_address(game, published, folder):  # noqa: F811
    token = published()
    refs = [card['printing_ref'] for card in stored(folder)[token]['snapshot']['cards']]
    missing = (404, {'detail': {'code': 'ART_NOT_FOUND'}})
    for path in (f'art/{refs[0]}/huge', f"art/{'0' * 48}/small", 'art/x/small'):
        assert answer(read(game, path)) == missing
    bad = ('0', '1234567890', '1/../2', '١', '', None)

    def spoil(document):
        for ref, product_id in zip(refs, bad):
            document['printings'][ref]['product_id'] = product_id
    edit(folder / 'cards.json', spoil)
    shown = ok(read(game, f'decks/{token}'))['cards']
    assert [(card['image_url'], card['large_image_url']) for card in shown[:len(bad)]] == [(None, None)] * len(bad)
    assert [answer(read(game, f'art/{ref}/small')) for ref in refs[:len(bad)]] == [missing] * len(bad)
    assert read(game, f'art/{refs[len(bad)]}/small').status_code == 302
    edit(folder / 'cards.json', lambda document: document.update(pictures=False))
    assert {card['image_url'] for card in ok(read(game, f'decks/{token}'))['cards']} == {None}
    assert answer(read(game, f'art/{refs[len(bad)]}/small')) == missing


def without(field):
    return lambda document: document.pop(field)


def other_game(document):
    for record in document['decks'].values():
        record['snapshot'] = {'title': 'Pokémon', 'version': 1, 'published_at': '2026-12-22T00:00:00Z', 'total': '0',
                              'identities': [], 'checks': {}}


def bad_quantity(document):
    for record in document['decks'].values():
        record['snapshot']['cards'][0]['quantity'] = '-1'


@pytest.mark.parametrize('name,change', [
    ('cards.json', without('enabled')), ('cards.json', without('cards')), ('cards.json', without('format')),
    ('cards.json', lambda document: document.update(format=2)), ('current.json', without('decks')),
    ('current.json', other_game), ('current.json', bad_quantity)],
    ids=['no switch', 'no cards', 'no format', 'newer format', 'no decks', 'another game', 'bad quantity'])
def test_a_file_that_cannot_be_used_answers_503(game, published, folder, name, change):  # noqa: F811
    token = published()
    every = paths(token, first_printing(folder, token))
    edit(folder / name, change)
    affected = every if name == 'cards.json' else every[:3]
    assert [answer(read(game, path)) for path in affected] == [UNAVAILABLE] * len(affected)


def test_a_missing_file_or_folder_and_a_waiting_restore_answer_503(game, published, folder, monkeypatch):  # noqa: F811
    token = published()
    every = paths(token, first_printing(folder, token))
    (folder / store.MARKER).write_text('backup\n')
    assert [answer(read(game, path)) for path in every[:3]] == [UNAVAILABLE] * 3
    (folder / store.MARKER).unlink()
    assert read(game, every[0]).status_code == 200
    for name in ('current.json', 'cards.json'):
        (folder / name).rename(folder / 'aside')
        affected = every if name == 'cards.json' else every[:3]
        assert [answer(read(game, path)) for path in affected] == [UNAVAILABLE] * len(affected)
        (folder / 'aside').rename(folder / name)
    monkeypatch.delenv('RIFTBOUND_PUBLIC_DIR')
    assert [answer(read(game, path)) for path in every] == [UNAVAILABLE] * len(every)


def test_the_card_file_is_parsed_once_until_it_is_replaced(game, published, folder, monkeypatch):  # noqa: F811
    token, parsed, parse = published(), [], public_cards._parse
    monkeypatch.setattr(public_cards, '_parse', lambda data: parsed.append(1) or parse(data))
    for expected in (1, 2):
        card_file.write()
        for _ in range(3):
            assert read(game, f'decks/{token}').status_code == 200
        assert len(parsed) == expected


def test_a_card_file_written_over_in_place_is_read_again(game, published, folder):  # noqa: F811
    path, file = f'decks/{published()}', folder / 'cards.json'
    assert read(game, path).status_code == 200
    inode, document = file.stat().st_ino, json.loads(file.read_text())
    file.write_text(json.dumps({**document, 'enabled': False}))
    assert file.stat().st_ino == inode
    assert answer(read(game, path)) == NOT_FOUND


def test_a_product_id_that_is_not_text_makes_the_card_file_unusable(game, published, folder):  # noqa: F811
    path, file = f'decks/{published()}', folder / 'cards.json'
    document = json.loads(file.read_text())
    next(iter(document['printings'].values()))['product_id'] = 7
    file.write_text(json.dumps(document))
    assert answer(read(game, path)) == UNAVAILABLE


def test_neither_game_answers_with_the_others_deck(game, user, published, folder, monkeypatch, tmp_path):  # noqa: F811
    from app.main import app as pokemon
    token = published()
    theirs = tmp_path / 'pokemon-public'
    theirs.mkdir()
    (theirs / 'current.json').write_text(json.dumps({'format': 1, 'revision': 0, 'decks': {}}))
    monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(theirs))
    http = TestClient(pokemon)
    assert http.get(f'/api/public/decks/{token}').status_code == 404
    # A Riftbound file in Pokémon's folder is an error, never a Deck.
    ok(show(game, user, by_token(token), 'listed'))
    (theirs / 'copy').write_bytes((folder / 'current.json').read_bytes())
    os.replace(theirs / 'copy', theirs / 'current.json')
    response = http.get(f'/api/public/decks/{token}')
    assert response.status_code == 503 and 'Public deck' not in response.text


def test_an_identity_changes_nothing(game, user, published):  # noqa: F811
    path = f'/api/public/decks/{published()}'
    headers = signed('GET', path, user=user, secret=RB_SECRET)
    assert game.http.get(path, headers=headers).content == game.http.get(path).content
