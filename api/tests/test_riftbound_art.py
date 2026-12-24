"""Riftbound's card pictures (#935): the redirect route, the addresses every read gives, and the off switch."""
import importlib.util
import re
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest

from app.core.art.urls import route_address
from app.core.catalog.card_facts import card_facts
from app.games.riftbound.art import picture_address
from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_inventory_reads import hold, owner, read

CDN = 'https://tcgplayer-cdn.tcgplayer.com/product'
CARD = ('Synthetic Dragon', '001/100')


def one_card(rb, **flags):  # noqa: F811
    """One Printing with a normal and a foil Edition: {'printing': id, 'editions': [ids]}."""
    _, made = seed(rb.url, [(*CARD, 'syn01', 'Synthetic Set 900', ('normal', 'foil'), flags)])
    return made[CARD]


def follow(rb, address):  # noqa: F811
    """Ask the backend for a public Riftbound address, as the gateway does, without following a redirect."""
    assert address.startswith('/api/riftbound/art/')
    path = address.replace('/api/riftbound/', '/api/', 1)
    return rb.http.get(path, headers=signed('GET', path), follow_redirects=False)


def without_checks(url, printing, source, source_id):
    """Give a Printing a source the schema refuses, to prove the view and the route refuse it too. Rolled back by the caller."""
    conn = psycopg.connect(url)
    for name in ('catalog_printing_check', 'catalog_printing_tcgcsv_source_id_check'):
        conn.execute(f'ALTER TABLE catalog_printing DROP CONSTRAINT {name}')
    conn.execute('UPDATE catalog_printing SET source=%s,source_id=%s WHERE id=%s', (source, source_id, printing))
    return conn


@pytest.mark.parametrize('source_id,size,address', [
    ('652798', 'small', f'{CDN}/652798_200w.jpg'), ('652798', 'large', f'{CDN}/652798_400w.jpg'),
    ('1', 'small', f'{CDN}/1_200w.jpg'), ('999999999', 'large', f'{CDN}/999999999_400w.jpg'),
    *[(bad, 'small', None) for bad in (None, '', '0', '01', '-1', '1.0', 'abc', '1000000000', '9' * 19, ' 1', '1 ', '1\n', '1/../2',
                                       '1@example.invalid', '\u0661', '\u00b2')],
    ('652798', 'medium', None), ('652798', '', None), ('652798', '../x', None)])
def test_the_address_is_built_only_from_a_product_id(source_id, size, address):
    assert picture_address(source_id, size) == address


def test_a_route_address_is_used_as_it_is_and_a_pokemon_source_still_gets_the_pokemon_route():
    printing = uuid4()
    own = f'/api/riftbound/art/{printing}/small'
    assert route_address(printing, own) == own
    assert route_address(printing, own, 'large') == f'/api/riftbound/art/{printing}/large'
    reviewed = '/api/public/edition-art/ref/small?v=1'
    assert route_address(printing, reviewed, 'large') == '/api/public/edition-art/ref/large?v=1'
    assert route_address(printing, 'https://example.invalid/a').startswith(f'/api/art/{printing}/small?v=')


def test_a_printing_redirects_to_its_own_picture_in_each_size(rb):  # noqa: F811
    printing = one_card(rb, product=652798)['printing']
    for size, width in (('small', 200), ('large', 400)):
        response = follow(rb, f'/api/riftbound/art/{printing}/{size}')
        assert (response.status_code, response.headers['location']) == (302, f'{CDN}/652798_{width}w.jpg')
        assert response.headers['cache-control'] == 'private, max-age=86400'
        assert response.content == b''


@pytest.mark.parametrize('path', [f'{uuid4()}/small', 'not-a-uuid/small', '{printing}/medium', '{printing}/200'],
                         ids=['unknown-printing', 'not-a-uuid', 'unknown-size', 'width'])
def test_anything_else_is_404_and_not_kept(rb, path):  # noqa: F811
    printing = one_card(rb)['printing']
    response = follow(rb, '/api/riftbound/art/' + path.format(printing=printing))
    assert (response.status_code, response.json()['detail']['code']) == (404, 'ART_NOT_FOUND')
    assert response.headers['cache-control'] == 'no-store' and 'location' not in response.headers


def test_a_signed_out_request_gets_no_redirect(rb):  # noqa: F811
    printing = one_card(rb)['printing']
    response = rb.http.get(f'/api/art/{printing}/small', follow_redirects=False)
    assert response.status_code == 401 and 'location' not in response.headers


def test_a_product_id_too_long_for_a_picture_has_none(rb):  # noqa: F811
    made = one_card(rb, product=1000000000)
    assert follow(rb, f"/api/riftbound/art/{made['printing']}/small").status_code == 404
    assert rb.get(f"/api/catalog/editions/{made['editions'][0]}").json()['art'] is None


@pytest.mark.parametrize('source,source_id', [('manual', None), ('manual', '652798'), ('tcgcsv', None), ('tcgcsv', '0'),
                                              ('tcgcsv', '-1'), ('tcgcsv', 'abc'), ('tcgcsv', '652798/../1'), ('tcgcsv', '1\n')])
def test_the_views_give_no_address_without_a_product_id(rb, source, source_id):  # noqa: F811
    made = one_card(rb)
    conn = without_checks(rb.url, made['printing'], source, source_id)
    try:
        for view, key, value in (('catalog_printing_art', 'printing_id', made['printing']),
                                 ('catalog_edition_art', 'edition_id', made['editions'][0])):
            assert conn.execute(f'SELECT low_image_url,high_image_url,small_art_url,large_art_url FROM {view} WHERE {key}=%s',
                                (value,)).fetchone() == (None,) * 4
    finally:
        conn.rollback()
        conn.close()


def read_addresses(rb):  # noqa: F811
    """A collector with one copy and a Deck that wants three: {read: [picture addresses]} for every read that has one."""
    made = one_card(rb)
    normal = made['editions'][0]
    user = str(uuid4())
    [shelf] = owner(rb.url, user, 'Shelf')
    hold(rb.url, user, shelf, normal, 1)
    deck = uuid4()
    with psycopg.connect(rb.url) as conn:
        conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Deck','deck')", (deck, user))
        conn.execute('INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity) VALUES (%s,%s,%s,3)', (user, deck, normal))
    with psycopg.connect(rb.url, row_factory=psycopg.rows.dict_row) as conn:
        facts = card_facts(conn, [normal])
    want = read(rb, '/api/want-list', user).json()
    return made['printing'], {
        'catalog': [e['art'] for e in rb.get('/api/catalog/editions').json()['editions']],
        'catalog edition': [rb.get(f'/api/catalog/editions/{normal}').json()['art']],
        'collection': [h['image_url'] for h in read(rb, '/api/collection/holdings', user).json()['holdings']],
        'collection edition': [h['image_url'] for h in read(rb, f'/api/collection/editions/{normal}', user).json()['holdings']],
        'deck': [line['image_url'] for line in read(rb, f'/api/decks/{deck}', user).json()['deck_list']['lines']],
        'deck cover': [row['cover']['image_url'] for row in read(rb, '/api/decks', user).json()['decks']],
        'want list': [line['image_url'] for section in want['sections'] for line in section['lines']],
        'want list total': [row['image_url'] for row in want['combined']],
        'card facts': [fact.image_url for fact in facts.values()],
    }


def test_every_read_gives_the_picture_on_riftbounds_own_route(rb):  # noqa: F811
    printing, found = read_addresses(rb)
    own = f'/api/riftbound/art/{printing}/small'
    assert found == {**{name: [own] for name in found}, 'catalog': [own, own]}
    assert follow(rb, own).status_code == 302


@pytest.fixture
def switch(rb, capsys):  # noqa: F811
    path = Path(__file__).resolve().parents[2] / 'scripts/riftbound_pictures.py'
    spec = importlib.util.spec_from_file_location('riftbound_pictures', path)
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)

    def run(*argv):
        assert script.main(list(argv)) == 0
        return capsys.readouterr().out.strip()
    yield run
    run('on')


def test_the_switch_turns_every_picture_off_and_on_again(rb, switch):  # noqa: F811
    assert switch() == 'on'
    assert (switch('off'), switch()) == ('off', 'off')
    printing, found = read_addresses(rb)
    assert {address for addresses in found.values() for address in addresses} == {None}
    assert follow(rb, f'/api/riftbound/art/{printing}/small').status_code == 404
    assert switch('on') == 'on'
    assert follow(rb, f'/api/riftbound/art/{printing}/small').status_code == 302


def test_a_missing_setting_reads_as_off(rb, switch):  # noqa: F811
    printing = one_card(rb)['printing']
    with psycopg.connect(rb.url) as conn:
        conn.execute('DELETE FROM riftbound_picture_setting')
    assert switch() == 'off'
    assert follow(rb, f'/api/riftbound/art/{printing}/small').status_code == 404
    assert switch('on') == 'on'
    assert re.fullmatch(rf'{CDN}/[0-9]+_200w\.jpg', follow(rb, f'/api/riftbound/art/{printing}/small').headers['location'])
