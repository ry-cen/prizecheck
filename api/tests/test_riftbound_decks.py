"""Riftbound Decks (#663, WP-E1 in #683): create, rename or move, the index, the detail, the batch Deck List change and
delete to Unsorted, served by the game-free core Decks routes against a disposable migrated Riftbound database with
synthetic rows. Standard is a Riftbound Deck's only Format, so nothing reads, writes or returns the Deck List's Target
Format column, and no route sets a Format. What the Format check answers is tested in test_riftbound_deck_format_checks.py,
publishing in test_riftbound_publications.py, the cost in test_riftbound_deck_cost.py, the TCGplayer exports in
test_riftbound_mass_entry.py, and the cover and the lines' Card Types in test_riftbound_deck_cover.py."""
import json
from uuid import uuid4

import psycopg
import pytest

from app.core.decks.index import deck_cursor_encode
from app.games.pokemon.runtime import POKEMON
from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, route_table, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_inventory_writes import (ABSENT, BEYOND_DOUBLE, LARGEST, add, call, commit, counts, editions,  # noqa: F401
                                             game, games, ok, pokemon_edition, refused, remove, revision, select, tree)

DECK_ROUTES = [('POST', '/api/decks'), ('GET', '/api/decks'), ('GET', f'/api/decks/{ABSENT}'),
               ('PATCH', f'/api/decks/{ABSENT}'), ('DELETE', f'/api/decks/{ABSENT}'),
               ('POST', f'/api/decks/{ABSENT}/deck-list/changes'), ('PUT', f'/api/decks/{ABSENT}/cover'),
               ('GET', f'/api/decks/{ABSENT}/format-checks')]


def create(game, user, name, key=None):
    return call(game, 'POST', '/api/decks', user, {'name': name, 'idempotency_key': str(key or uuid4())})


def index(game, user, cursor=None):
    return ok(call(game, 'GET', '/api/decks', user, **({'cursor': cursor} if cursor else {})))


def detail(game, user, deck_id):
    return call(game, 'GET', f'/api/decks/{deck_id}', user)


def change(game, user, deck_id, list_revision, changes, key=None):
    return call(game, 'POST', f'/api/decks/{deck_id}/deck-list/changes', user, {
        'revision': list_revision, 'idempotency_key': str(key or uuid4()),
        'changes': [{'edition_id': edition, 'quantity': str(quantity)} for edition, quantity in changes]})


def edit(game, user, deck, key=None, **fields):
    return call(game, 'PATCH', f"/api/decks/{deck['id']}", user,
                {'version': deck['version'], 'idempotency_key': str(key or uuid4()), **fields})


def delete(game, user, deck, key=None, name=None):
    return call(game, 'DELETE', f"/api/decks/{deck['id']}", user, {
        'name': deck['name'] if name is None else name, 'version': deck['version'], 'idempotency_key': str(key or uuid4())})


def lines(body):
    """{Edition: quantity} of a Deck List."""
    return {line['edition_id']: line['quantity'] for line in body['deck_list']['lines']}


def owned(body):
    """{Edition: (in this Deck, elsewhere, not owned)} of a detail or change answer."""
    return {row['edition_id']: (row['in_deck'], row['elsewhere'], row['not_owned']) for row in body['ownership']}


def summaries(game, user):
    return {row['name']: (row['deck_list_total'], row['in_deck']) for row in index(game, user)['decks']}


@pytest.mark.parametrize('method,path', DECK_ROUTES)
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_every_deck_route_requires_a_riftbound_signed_user(rb, method, path, case):  # noqa: F811
    body = b'' if method == 'GET' else b'{}'
    headers = {} if case == 'no-headers' else signed(method, path, secret=POKEMON_SECRET, body=body)
    response = rb.http.request(method, path, headers={**headers, 'content-type': 'application/json'}, content=body or None)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_riftbound_serves_the_deck_fundamentals_and_no_format_route(entry, game):  # noqa: F811
    decks = sorted((tuple(methods), path) for methods, path, _ in route_table(entry.app) if path.startswith('/api/decks'))
    assert decks == [(('DELETE',), '/api/decks/{deck_id}'), (('DELETE',), '/api/decks/{deck_id}/publication'),
                     (('GET',), '/api/decks'), (('GET',), '/api/decks/{deck_id}'),
                     (('GET',), '/api/decks/{deck_id}/cost'),
                     (('GET',), '/api/decks/{deck_id}/exports/tcgplayer'), (('GET',), '/api/decks/{deck_id}/exports/tcgplayer.txt'),
                     (('GET',), '/api/decks/{deck_id}/format-checks'), (('GET',), '/api/decks/{deck_id}/pick-list'),
                     (('GET',), '/api/decks/{deck_id}/publication'), (('GET',), '/api/decks/{deck_id}/text-export'),
                     (('PATCH',), '/api/decks/{deck_id}'), (('PATCH',), '/api/decks/{deck_id}/publication/visibility'),
                     (('POST',), '/api/decks'), (('POST',), '/api/decks/import'),
                     (('POST',), '/api/decks/import/review'), (('POST',), '/api/decks/{deck_id}/deck-list/changes'),
                     (('POST',), '/api/decks/{deck_id}/pick-list/confirm'), (('POST',), '/api/decks/{deck_id}/publication'),
                     (('PUT',), '/api/decks/{deck_id}/cover'), (('PUT',), '/api/decks/{deck_id}/publication')]
    document = entry.app.openapi()  # only a Published Deck says its format
    private = [item for path, item in document['paths'].items() if not path.startswith('/api/public/')]
    schemas = {name: schema for name, schema in document['components']['schemas'].items() if name != 'PublishedDeck'}
    assert 'target_format' not in json.dumps([private, schemas])
    user = str(uuid4())
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    for method, path in (('PUT', f'/api/decks/{deck}/deck-list/target-format'), ('GET', f'/api/decks/{deck}/live-export'),
                         ('POST', f'/api/decks/{deck}/deck-list/lines')):
        assert call(game, method, path, user, None if method == 'GET' else {}).status_code in (404, 405), path


def test_the_target_format_column_stays_standard_and_is_never_returned(game):
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    deck = ok(create(game, user, 'Dragons'), 201)['location']
    with psycopg.connect(game.url) as conn:  # the inherited core column refuses Pokémon's other Formats here
        for value in ('expanded', 'glc'):
            with pytest.raises(psycopg.errors.CheckViolation) as error, conn.transaction():
                conn.execute('UPDATE deck_list SET target_format=%s WHERE owner_id=%s AND deck_id=%s', (value, user, deck['id']))
            assert error.value.diag.constraint_name == 'deck_list_target_format_check'
    answers = [ok(change(game, user, deck['id'], 1, [(normal, 2)])), ok(detail(game, user, deck['id'])), index(game, user),
               ok(edit(game, user, deck, name='Wyrms'))]
    for answer in answers:
        assert 'standard' not in json.dumps(answer) and 'format' not in json.dumps(answer)
    with psycopg.connect(game.url) as conn:
        assert conn.execute('SELECT target_format FROM deck_list WHERE owner_id=%s', (user,)).fetchone()[0] == 'standard'


def test_a_deck_is_created_renamed_listed_read_changed_and_deleted_to_unsorted(game):
    normal, foil, sprite = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']
    before = revision(game, user)

    key = uuid4()
    created = ok(create(game, user, '  Dragons ', key), 201)
    deck = created['location']
    assert (deck['name'], deck['kind'], deck['parent_id'], deck['depth'], created['owner_revision']) == (
        'Dragons', 'deck', None, 1, before + 1)
    assert ok(create(game, user, '  Dragons ', key), 201) == created
    assert refused(create(game, user, 'Other', key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    assert refused(create(game, user, 'unsorted')) == (409, 'LOCATION_NAME_CONFLICT')
    assert refused(create(game, user, 'dragons')) == (409, 'LOCATION_NAME_CONFLICT')
    assert refused(create(game, user, '   ')) == (422, 'INVALID_LOCATION_NAME')
    assert index(game, user) == {'decks': [{**deck, 'deck_list_total': '0', 'in_deck': '0', 'cover': None}],
                                 'owner_revision': before + 1, 'next_cursor': None}
    empty = ok(detail(game, user, deck['id']))
    assert empty == {'deck': deck, 'owner_revision': before + 1, 'deck_list': {'revision': 1, 'lines': []}, 'ownership': [],
                     'cover_edition_id': None}

    # One batch sets several lines; a Deck List change moves neither the owner revision nor any Holding.
    changed = ok(change(game, user, deck['id'], 1, [(normal, 3), (sprite, 1)]))
    assert (changed['deck_id'], changed['deck_list']['revision'], lines(changed)) == (
        deck['id'], 2, {normal: '3', sprite: '1'})
    assert revision(game, user) == before + 1
    shelf = ok(call(game, 'POST', '/api/location-tree', user, {'name': 'Shelf', 'idempotency_key': str(uuid4())}), 201)
    ok(add(game, user, deck['id'], [(normal, 2)]))
    ok(add(game, user, shelf['location']['id'], [(normal, 4)]))
    read = ok(detail(game, user, deck['id']))
    assert owned(read) == {normal: ('2', '1', '0'), sprite: ('0', '0', '1')}
    [elsewhere] = next(row for row in read['ownership'] if row['edition_id'] == normal)['locations']
    assert (elsewhere['name'], elsewhere['quantity']) == ('Shelf', '4')
    # A line shows its card exactly as a Holding of the same Edition does.
    [holding] = [row for row in ok(call(game, 'GET', f'/api/collection/editions/{normal}', user))['holdings']
                 if row['location_id'] == deck['id']]
    [line] = [line for line in read['deck_list']['lines'] if line['edition_id'] == normal]
    assert line == {**{key: holding[key] for key in line if key not in ('quantity', 'in_deck', 'card_types')},
                    'quantity': '3', 'in_deck': '2', 'card_types': []}
    assert (line['printing_name'], line['descriptor']) == ('Synthetic Dragon', {'finish': 'normal'})
    assert summaries(game, user) == {'Dragons': ('4', '2')}
    # 0 removes a line; a 0 for an Edition the list doesn't have changes nothing.
    assert lines(ok(change(game, user, deck['id'], 2, [(sprite, 0), (foil, 0)]))) == {normal: '3'}

    # Rename, then a stale version is refused.
    renamed = ok(edit(game, user, deck, name='Wyrms'))['location']
    assert (renamed['name'], renamed['version']) == ('Wyrms', deck['version'] + 1)
    assert refused(edit(game, user, deck, name='Stale')) == (409, 'STALE_LOCATION')
    assert refused(call(game, 'PATCH', f"/api/location-tree/{deck['id']}", user,
                        {'version': renamed['version'], 'name': 'Sneaky', 'idempotency_key': str(uuid4())})) == (
        409, 'DECK_REQUIRES_DECK_COMMAND')

    # Delete: confirmed by name and version; the Deck's copies go to the root Unsorted.
    assert refused(delete(game, user, renamed, name='Dragons')) == (409, 'LOCATION_NAME_CONFIRMATION_MISMATCH')
    assert refused(delete(game, user, deck)) == (409, 'STALE_LOCATION')
    owner_before = revision(game, user)
    key = uuid4()
    deleted = ok(delete(game, user, renamed, key))
    assert deleted == {'deleted_id': deck['id'], 'unsorted_id': root['id'], 'edition_count': 1, 'copy_count': '2',
                       'owner_revision': owner_before + 1}
    assert ok(delete(game, user, renamed, key)) == deleted
    assert counts(game, user, normal) == {root['id']: '2', shelf['location']['id']: '4'}
    assert refused(detail(game, user, deck['id'])) == (404, 'DECK_NOT_FOUND')
    assert refused(change(game, user, deck['id'], 3, [(normal, 1)])) == (404, 'DECK_NOT_FOUND')
    assert index(game, user)['decks'] == [] and sorted(tree(game, user)) == ['Shelf', 'Unsorted']


def test_copies_put_into_a_deck_beyond_its_list_grow_the_list_and_stale_its_revision(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    ok(change(game, user, deck, 1, [(normal, 1)]))

    # An Add of more copies than the line asks for raises the line to the copies held.
    ok(add(game, user, deck, [(normal, 3)]))
    read = ok(detail(game, user, deck))
    assert (read['deck_list']['revision'], lines(read)) == (3, {normal: '3'})
    assert refused(change(game, user, deck, 2, [(normal, 4)])) == (409, 'STALE_DECK_LIST')
    # A Move in of an Edition the list lacks starts its line.
    ok(add(game, user, root, [(foil, 2)]))
    ok(commit(game, user, select(game, user, [(root, foil, 2)]), deck))
    read = ok(detail(game, user, deck))
    assert (read['deck_list']['revision'], lines(read)) == (4, {normal: '3', foil: '2'})
    assert refused(change(game, user, deck, 3, [(normal, 4)])) == (409, 'STALE_DECK_LIST')
    # Copies that stay within their line leave the list and its revision alone.
    ok(remove(game, user, select(game, user, [(deck, normal, 1)])))
    ok(add(game, user, deck, [(normal, 1)]))
    assert ok(detail(game, user, deck))['deck_list'] == read['deck_list']
    assert lines(ok(change(game, user, deck, 4, [(normal, 4)]))) == {normal: '4', foil: '2'}


def test_a_deck_moves_into_another_location_and_back_to_the_top(game):
    user = str(uuid4())
    deck = ok(create(game, user, 'Dragons'), 201)['location']
    shelf = ok(call(game, 'POST', '/api/location-tree', user, {'name': 'Shelf', 'idempotency_key': str(uuid4())}),
               201)['location']
    moved = ok(edit(game, user, deck, parent_id=shelf['id'], parent_version=shelf['version']))['location']
    assert (moved['parent_id'], moved['depth'], moved['version']) == (shelf['id'], 2, deck['version'] + 1)
    assert ok(detail(game, user, deck['id']))['deck'] == moved
    assert [(row['id'], row['parent_id']) for row in index(game, user)['decks']] == [(deck['id'], shelf['id'])]
    assert tree(game, user)['Dragons']['parent_id'] == shelf['id']
    top = ok(edit(game, user, moved, parent_id=None))['location']
    assert (top['parent_id'], ok(detail(game, user, deck['id']))['deck']['parent_id']) == (None, None)


def test_deleting_a_nested_deck_puts_its_copies_in_the_root_unsorted(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    shelf = ok(call(game, 'POST', '/api/location-tree', user, {'name': 'Shelf', 'idempotency_key': str(uuid4())}),
               201)['location']
    deck = ok(create(game, user, 'Dragons'), 201)['location']
    nested = ok(edit(game, user, deck, parent_id=shelf['id'], parent_version=shelf['version']))['location']
    ok(add(game, user, deck['id'], [(normal, 3), (foil, 1)]))
    ok(add(game, user, root, [(normal, 2)]))

    deleted = ok(delete(game, user, nested))
    assert (deleted['deleted_id'], deleted['unsorted_id'], deleted['edition_count'], deleted['copy_count']) == (
        deck['id'], root, 2, '4')
    assert (counts(game, user, normal), counts(game, user, foil)) == ({root: '5'}, {root: '1'})
    assert refused(detail(game, user, deck['id'])) == (404, 'DECK_NOT_FOUND')
    assert index(game, user)['decks'] == [] and sorted(tree(game, user)) == ['Shelf', 'Unsorted']


def test_stale_revisions_are_refused_and_replays_answer_as_before(game, monkeypatch):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    key = uuid4()
    first = ok(change(game, user, deck, 1, [(normal, 2), (foil, 1)], key))
    assert first['deck_list']['revision'] == 2
    assert refused(change(game, user, deck, 1, [(normal, 5)])) == (409, 'STALE_DECK_LIST')
    assert lines(ok(detail(game, user, deck))) == {normal: '2', foil: '1'}
    second = ok(change(game, user, deck, 2, [(normal, 4)]))
    # The same key and batch, in any order, answers as computed then and writes nothing more.
    assert ok(change(game, user, deck, 1, [(foil, 1), (normal, 2)], key)) == first
    assert refused(change(game, user, deck, 1, [(normal, 3)], key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    assert ok(detail(game, user, deck))['deck_list'] == second['deck_list']
    assert refused(change(game, user, deck, 3, [])) == (422, 'NO_CHANGES')
    assert refused(change(game, user, deck, 3, [(normal, 1), (normal, 2)])) == (422, 'DUPLICATE_EDITION')
    assert refused(change(game, user, deck, 3, [(normal, -1)])) == (422, 'INVALID_QUANTITY')

    # An index cursor binds the owner revision: a page read after a change is refused, as is another game's cursor.
    for n in range(31):
        ok(create(game, user, f'Deck {n:02d}'), 201)
    page = index(game, user)
    assert len(page['decks']) == 30 and page['next_cursor']
    rest = index(game, user, page['next_cursor'])
    assert ([row['name'] for row in page['decks']], [row['name'] for row in rest['decks']], rest['next_cursor']) == (
        [f'Deck {n:02d}' for n in range(30)], ['Deck 30', 'Dragons'], None)
    ok(create(game, user, 'Newest'), 201)
    stale = call(game, 'GET', '/api/decks', user, cursor=page['next_cursor'])
    assert refused(stale) == (409, 'INVENTORY_CHANGED')
    monkeypatch.setenv('INTERNAL_AUTH_SECRET', POKEMON_SECRET)
    foreign = deck_cursor_encode(user, revision(game, user), {'sort_name': 'deck 00', 'id': uuid4()},
                                 secret=POKEMON.cursor_secret)
    assert refused(call(game, 'GET', '/api/decks', user, cursor=foreign)) == (400, 'INVALID_CURSOR')


def test_only_an_edition_in_the_riftbound_catalog_starts_a_line(games):
    rb, pk = games['riftbound'], games['pokemon']
    _, old = seed(rb.url, [('Synthetic Retired Hero', '009/100', 'old01', 'Old Synthetic Set', ('normal',))])
    retired = old[('Synthetic Retired Hero', '009/100')]['editions'][0]
    user = str(uuid4())
    deck = ok(create(rb, user, 'Dragons'), 201)['location']['id']
    ok(change(rb, user, deck, 1, [(retired, 2)]))
    normal, _, _ = editions(rb.url)  # a newer generation without the retired Edition
    pokemon_only = str(uuid4())
    pokemon_edition(pk.url, pokemon_only)  # available in the Pokémon catalog only

    for unavailable in (ABSENT, pokemon_only, str(uuid4())):
        assert refused(change(rb, user, deck, 2, [(normal, 1), (unavailable, 1)])) == (422, 'EDITION_UNAVAILABLE')
    read = ok(detail(rb, user, deck))
    assert (read['deck_list']['revision'], lines(read)) == (2, {retired: '2'})  # nothing written
    # A line whose Edition was retired can still be changed or removed; it keeps its card's display.
    assert [line['printing_name'] for line in read['deck_list']['lines']] == ['Synthetic Retired Hero']
    assert lines(ok(change(rb, user, deck, 2, [(retired, 5), (normal, 1)]))) == {retired: '5', normal: '1'}
    assert lines(ok(change(rb, user, deck, 3, [(retired, 0)]))) == {normal: '1'}
    assert refused(change(rb, user, deck, 4, [(retired, 1)])) == (422, 'EDITION_UNAVAILABLE')


def test_two_owners_are_isolated(game):
    normal, _, _ = editions(game.url)
    alice, bob = str(uuid4()), str(uuid4())
    mine = ok(create(game, alice, 'Dragons'), 201)['location']
    ok(change(game, alice, mine['id'], 1, [(normal, 2)]))
    theirs = ok(create(game, bob, 'Dragons'), 201)['location']  # the same name is no conflict across owners
    before = (index(game, alice), ok(detail(game, alice, mine['id'])), revision(game, alice), tree(game, alice))

    assert refused(detail(game, bob, mine['id'])) == (404, 'DECK_NOT_FOUND')
    assert refused(change(game, bob, mine['id'], 2, [(normal, 9)])) == (404, 'DECK_NOT_FOUND')
    assert refused(edit(game, bob, mine, name='Mine now')) == (404, 'DECK_NOT_FOUND')
    assert refused(delete(game, bob, mine)) == (404, 'DECK_NOT_FOUND')
    assert [row['id'] for row in index(game, bob)['decks']] == [theirs['id']]
    assert (index(game, alice), ok(detail(game, alice, mine['id'])), revision(game, alice), tree(game, alice)) == before


def stored_lines(url, user):
    with psycopg.connect(url) as conn:
        return conn.execute('SELECT deck_id::text,edition_id::text,quantity FROM deck_list_line WHERE owner_id=%s',
                            (user,)).fetchall()


def test_colliding_deck_ids_stay_in_their_game(games):
    """One user id, Deck id, Edition id and idempotency key in both games' databases: each app reads and writes only its
    own Deck, and only Pokémon's answers carry a Target Format."""
    rb, pk = games['riftbound'], games['pokemon']
    edition = editions(rb.url)[0]
    pokemon_edition(pk.url, edition)
    user, deck, key = str(uuid4()), str(uuid4()), uuid4()
    for url in (rb.url, pk.url):
        with psycopg.connect(url) as conn:
            conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
            conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Shared','deck')", (deck, user))

    riftbound = ok(change(rb, user, deck, 1, [(edition, 3)], key))
    pokemon = ok(change(pk, user, deck, 1, [(edition, 5)], key))
    assert (lines(riftbound), lines(pokemon), pokemon['target_format']) == ({edition: '3'}, {edition: '5'}, 'standard')
    assert (stored_lines(rb.url, user), stored_lines(pk.url, user)) == ([(deck, edition, 3)], [(deck, edition, 5)])
    assert lines(ok(detail(rb, user, deck))) == {edition: '3'} and lines(ok(detail(pk, user, deck))) == {edition: '5'}

    shared = {'id': deck, 'name': 'Shared', 'version': 1}
    renamed = ok(edit(rb, user, shared, name='Riftbound only'))['location']
    assert [row['name'] for row in index(pk, user)['decks']] == ['Shared']
    ok(delete(rb, user, renamed))
    assert (index(rb, user)['decks'], stored_lines(rb.url, user)) == ([], [])
    [row] = index(pk, user)['decks']
    assert (row['id'], row['name'], row['deck_list_total'], row['target_format']) == (deck, 'Shared', '5', 'standard')
    assert stored_lines(pk.url, user) == [(deck, edition, 5)]


def test_quantities_beyond_a_double_are_exact(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    changed = ok(change(game, user, deck, 1, [(normal, BEYOND_DOUBLE), (foil, LARGEST)]))
    assert lines(changed) == {normal: '9007199254740993', foil: str(LARGEST)}
    assert refused(change(game, user, deck, 2, [(normal, LARGEST + 1)])) == (422, 'INVALID_QUANTITY')
    ok(add(game, user, deck, [(normal, BEYOND_DOUBLE - 1)]))
    ok(add(game, user, root, [(normal, 1), (foil, LARGEST)]))
    read = ok(detail(game, user, deck))
    assert owned(read) == {normal: ('9007199254740992', '1', '0'), foil: ('0', str(LARGEST), '0')}
    assert summaries(game, user) == {'Dragons': (str(BEYOND_DOUBLE + LARGEST), '9007199254740992')}
    # Deleting the Deck merges its copies into Unsorted exactly, and refuses to pass the most one Holding holds.
    ok(add(game, user, deck, [(foil, 1)]))
    [deck_row] = index(game, user)['decks']
    assert refused(delete(game, user, deck_row)) == (409, 'QUANTITY_OVERFLOW')
    ok(remove(game, user, select(game, user, [(deck, foil, 1)])))
    deleted = ok(delete(game, user, deck_row))
    assert (deleted['edition_count'], deleted['copy_count']) == (1, str(BEYOND_DOUBLE - 1))
    assert counts(game, user, normal) == {root: str(BEYOND_DOUBLE)}


def test_a_deck_command_never_opens_the_pokemon_database(game, monkeypatch):
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    opened, real = [], psycopg.connect

    def connect(conninfo='', *args, **kwargs):
        opened.append(conninfo)
        return real(conninfo, *args, **kwargs)
    monkeypatch.setattr(psycopg, 'connect', connect)
    deck = ok(create(game, user, 'Dragons'), 201)['location']
    ok(change(game, user, deck['id'], 1, [(normal, 2)]))
    ok(detail(game, user, deck['id']))
    index(game, user)
    ok(delete(game, user, ok(edit(game, user, deck, name='Wyrms'))['location']))
    assert opened and set(opened) == {game.url}
