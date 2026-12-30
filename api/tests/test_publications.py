"""Private publication commands and anonymous sanitized object reads."""
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4
import json
import os
import sys
import pytest
from app.core.publications import publish
from test_holdings import fixture, call, add, client
from test_decks import create
from test_title_rules import ADDRESS, PUBLISHED, REFUSED_ONCE_EACH

sys.path.insert(0, str(Path(__file__).parent / 'catalog_process_fixture'))
import publish_gate_fixture  # noqa: E402


@pytest.fixture(autouse=True)
def public_objects(tmp_path, monkeypatch):
    monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(tmp_path))
    from app.games.pokemon.publications.store import public_projection_store
    with public_projection_store().writer(initialize=True):
        pass


def list_cards(owner, deck, quantities):
    """Make the Deck's Deck List exactly ``{edition_id: quantity}`` (fixture state written to PostgreSQL), whatever the Deck
    holds: a published snapshot reads only these lines. Once Holdings added to a Deck extend its Deck List (ticket 05),
    copies already added are simply overwritten here. Advances the Deck List revision."""
    import psycopg
    with psycopg.connect(os.environ['DATABASE_URL']) as conn:
        conn.execute('DELETE FROM deck_list_line WHERE owner_id=%s AND deck_id=%s', (owner, deck))
        for edition, quantity in quantities.items():
            conn.execute('INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity) VALUES (%s,%s,%s,%s)',
                         (owner, deck, edition, int(quantity)))
        assert conn.execute('UPDATE deck_list SET revision=revision+1 WHERE owner_id=%s AND deck_id=%s',
                            (owner, deck)).rowcount == 1


def command(owner, deck, method='POST', title='Public deck', key=None):
    """A publication command on the Deck. These tests publish Deck Lists that aren't legal in any Format, so the Deck is
    exempt from the publish gate (``publish_gate_fixture``); the gate's own tests are in test_publish_gate.py."""
    publish_gate_fixture.exempt(deck)
    body = {'idempotency_key': str(key or uuid4())}
    if method != 'DELETE':
        body['title'] = title
    return call(method, f'/api/decks/{deck}/publication', owner, body)


REF = '^[0-9a-f]{48}$'
# The display facts a snapshot row freezes for the Published Deck page (app redesign #183).
DISPLAY_KEYS = ('card_kind', 'trainer_type', 'evolves_from', 'evolution_root', 'evolution_stage')


def stored_decks():
    from pathlib import Path
    return json.loads((Path(os.environ['PUBLIC_PROJECTION_DIR']) / 'current.json').read_text())


def edition_refs(edition):
    import psycopg
    with psycopg.connect(os.environ['DATABASE_URL']) as conn:
        return conn.execute("""SELECT e.public_ref,p.public_ref FROM catalog_edition e
          JOIN catalog_printing p ON p.id=e.printing_id WHERE e.id=%s""", (edition,)).fetchone()


def published_refs(snapshot):
    return [(e['edition_ref'], e['printing_ref']) for i in snapshot['identities'] for e in i['editions']]


def legacy_snapshot(token):
    """Rewrite one published snapshot as a pre-reference object, in canonical jsonb key order."""
    import psycopg
    from pathlib import Path
    path = Path(os.environ['PUBLIC_PROJECTION_DIR']) / 'current.json'
    state = json.loads(path.read_text())
    snapshot = state['decks'][token]['snapshot']
    for identity in snapshot['identities']:
        for edition in identity['editions']:
            del edition['edition_ref'], edition['printing_ref']
            edition.pop('printing_name', None)  # published before Deck Lists 09
            for key in DISPLAY_KEYS:  # published before app redesign #183
                edition.pop(key, None)
    # A format pydantic would re-render ('Z'), so a model round trip is detectable.
    snapshot['published_at'] = '2025-01-02T03:04:05.123456+00:00'
    with psycopg.connect(os.environ['DATABASE_URL']) as conn:
        snapshot = conn.execute('SELECT %s::jsonb', (json.dumps(snapshot),)).fetchone()[0]
    state['decks'][token]['snapshot'] = snapshot
    path.write_text(json.dumps(state, ensure_ascii=False, separators=(',', ':')))
    return snapshot


def snapshot_text(token):
    return json.dumps(stored_decks()['decks'][token]['snapshot'], ensure_ascii=False, separators=(',', ':'))


def test_legacy_snapshot_without_references_reads_without_guessed_associations():
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 3})
    token = command(owner, deck).json()['token']
    legacy_snapshot(token)
    response = client.get(f'/api/public/decks/{token}')
    assert response.status_code == 200
    # Absent references stay absent in the stored object; the typed read model reports them as null.
    for identity in stored_decks()['decks'][token]['snapshot']['identities']:
        for stored in identity['editions']:
            assert 'edition_ref' not in stored and 'printing_ref' not in stored and 'printing_name' not in stored
    for identity in response.json()['identities']:
        for shown in identity['editions']:
            assert shown['edition_ref'] is None and shown['printing_ref'] is None and shown['printing_name'] is None
            assert shown['quantity'] == '3'


def test_owner_visibility_change_on_legacy_snapshot_leaves_stored_json_byte_identical():
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 3})
    token = command(owner, deck).json()['token']
    legacy_snapshot(token)
    before = snapshot_text(token)
    assert 'edition_ref' not in before
    for visibility in ('listed', 'unlisted'):
        response = call('PATCH', f'/api/decks/{deck}/publication/visibility', owner,
                        {'visibility': visibility, 'idempotency_key': str(uuid4())})
        assert response.status_code == 200, response.text
        assert stored_decks()['decks'][token]['visibility'] == visibility
        after = snapshot_text(token)
        assert after == before
        assert 'edition_ref' not in after and 'printing_ref' not in after and 'printing_name' not in after
        assert '2025-01-02T03:04:05.123456+00:00' in after


def test_snapshot_allowlist_private_edits_republish_revoke_and_burned_url():
    owner, other, leaf, _, edition, _ = fixture()
    deck = create(owner, 'Private name never public').json()['location']['id']
    add(owner, leaf, edition, '50')
    list_cards(owner, deck, {edition: 59})
    key = uuid4()
    publish = command(owner, deck, key=key)
    assert publish.status_code == 200, publish.text
    assert command(owner, deck, key=key).json() == publish.json()
    token = publish.json()['token']
    assert len(token) == 32
    path = f'/api/public/decks/{token}'
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    assert response.headers['x-robots-tag'] == 'noindex, nofollow'
    snapshot = response.json()
    assert set(snapshot) == {'title', 'published_at', 'version', 'target_format', 'total', 'identities', 'checks'}
    assert snapshot['title'] == 'Public deck' and snapshot['total'] == '59' and snapshot['version'] == 1
    identity = snapshot['identities'][0]
    assert set(identity) == {'name', 'quantity', 'editions'}
    assert set(identity['editions'][0]) == {'set_id','set_name','collector_number','variant','image_url','quantity','edition_ref','printing_ref','printing_name','large_image_url','position',*DISPLAY_KEYS}
    assert identity['editions'][0]['printing_name'] == 'Pikachu'
    assert published_refs(snapshot) == [edition_refs(edition)]
    assert all(__import__('re').fullmatch(REF[1:-1], ref) for pair in published_refs(snapshot) for ref in pair)
    assert set(snapshot['checks']) == {'size_status','shortage','excess','identities','disclaimer'}
    assert set(snapshot['checks']['identities'][0]) == {'name','quantity','status'}
    serialized = json.dumps(snapshot)
    for private in (owner, other, leaf, deck, edition, 'Private name never public', 'location_id', 'owner_id', 'email', 'owner_revision'):
        assert private not in serialized
    assert command(other, deck).status_code == 404
    assert command(other, deck, 'DELETE').status_code == 404
    list_cards(owner, deck, {edition: 61})
    add(owner, deck, edition, '2')
    assert client.get(path).json() == snapshot
    republished = command(owner, deck, 'PUT', 'Updated title')
    assert republished.status_code == 200 and republished.json()['token'] == token
    current = client.get(path).json()
    assert current['version'] == 2 and current['total'] == '61' and current['title'] == 'Updated title'
    assert published_refs(current) == [edition_refs(edition)]
    assert [e['quantity'] for i in current['identities'] for e in i['editions']] == ['61']
    assert command(owner, deck, 'DELETE').status_code == 200
    revoked = client.get(path)
    unknown = client.get('/api/public/decks/' + 'x'*32)
    assert revoked.status_code == unknown.status_code == 404
    assert revoked.json() == unknown.json()
    new = command(owner, deck).json()['token']
    assert new != token and client.get(path).status_code == 404
    assert client.get(f'/api/public/decks/{new}').json()['version'] == 1


def test_public_reads_do_not_need_private_database_and_storage_outage_is_not_404(monkeypatch):
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 1})
    token = command(owner, deck).json()['token']
    monkeypatch.setenv('DATABASE_URL', 'postgresql://unreachable:1/private')
    assert client.get(f'/api/public/decks/{token}').json()['total'] == '1'
    from pathlib import Path
    (Path(os.environ['PUBLIC_PROJECTION_DIR']) / 'current.json').unlink()
    assert client.get(f'/api/public/decks/{token}').status_code == 503
    assert client.get('/api/public/decks/' + 'z'*32).status_code == 503


def test_failed_object_write_preserves_whole_snapshot_and_retry_recovers(monkeypatch):
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 1})
    token = command(owner, deck).json()['token']
    path = f'/api/public/decks/{token}'
    old = client.get(path).json()
    refs = edition_refs(edition)
    assert published_refs(old) == [refs]
    list_cards(owner, deck, {edition: 3})
    key = uuid4()
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', lambda *args: (_ for _ in ()).throw(OSError('object storage unavailable')))
        response = command(owner, deck, 'PUT', key=key)
        assert response.status_code == 503
        assert client.get(path).json() == old
    # The failed command is durably queued with its references; the old object is untouched.
    assert published_refs(client.get(path).json()) == [refs]
    retried = command(owner, deck, 'PUT', key=key)
    assert retried.status_code == 200 and retried.json()['version'] == 2
    replayed = client.get(path).json()
    assert replayed['total'] == '3'
    assert published_refs(replayed) == [refs]
    assert [e['quantity'] for i in replayed['identities'] for e in i['editions']] == ['3']
    assert command(owner, deck, 'PUT', key=key).json() == retried.json()
    revoke_key = uuid4()
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', lambda *args: (_ for _ in ()).throw(OSError('unavailable')))
        assert command(owner, deck, 'DELETE', key=revoke_key).status_code == 503
    assert command(owner, deck, 'DELETE', key=revoke_key).status_code == 200
    assert client.get(path).status_code == 404


def test_failed_republish_replay_cannot_revive_a_revoked_token_or_erase_the_invalidation(monkeypatch):
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 1})
    token = command(owner, deck).json()['token']
    path = f'/api/public/decks/{token}'
    stale = uuid4()
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', lambda *args: (_ for _ in ()).throw(OSError('object storage unavailable')))
        assert command(owner, deck, 'PUT', key=stale).status_code == 503
    # The queued PUT is replayed before the DELETE, which is then the newest authority.
    assert command(owner, deck, 'DELETE').status_code == 200
    assert client.get(path).status_code == 404 and token not in stored_decks()['decks']
    replay = command(owner, deck, 'PUT', key=stale)
    assert replay.status_code == 200 and replay.json()['revoked'] is False
    assert client.get(path).status_code == 404 and token not in stored_decks()['decks']


NOTHING = {'token': None, 'version': None, 'title': None, 'visibility': None, 'projection_pending': False}


def deck_status(owner, deck):
    return call('GET', f'/api/decks/{deck}/publication', owner).json()


def owned_publications(owner):
    return call('GET', '/api/publications', owner).json()['publications']


def by_link(owner, token, visibility=None):
    body = {'idempotency_key': str(uuid4())}
    if visibility is None:
        return call('DELETE', f'/api/publications/{token}', owner, body)
    return call('PATCH', f'/api/publications/{token}/visibility', owner, {**body, 'visibility': visibility})


@contextmanager
def failing_public_writes(monkeypatch):
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', lambda *args: (_ for _ in ()).throw(OSError('object storage unavailable')))
        yield


@pytest.mark.parametrize('finish', ['the same revoke again', 'a new revoke by link', 'a visibility change by link', 'a new publish'])
def test_an_unfinished_revoke_is_reported_until_a_later_command_finishes_it(monkeypatch, finish):
    owner, other, _, _, edition, _ = fixture()
    deck, key = create(owner).json()['location']['id'], uuid4()
    list_cards(owner, deck, {edition: 1})
    token = command(owner, deck, title='Going').json()['token']
    page = f'/api/public/decks/{token}'
    assert client.get(page).status_code == 200
    with failing_public_writes(monkeypatch):
        assert command(owner, deck, 'DELETE', key=key).status_code == 503
        assert by_link(owner, token).status_code == 503  # a retry that fails too changes nothing
    # The public page still opens, so neither read says that nothing is public.
    assert client.get(page).status_code == 200
    assert deck_status(owner, deck) == {**NOTHING, 'projection_pending': True}
    assert owned_publications(owner) == [{'token': token, 'version': 1, 'title': 'Going', 'visibility': 'unlisted',
                                          'deck_id': deck, 'projection_pending': True}]
    # Nobody else learns of it.
    assert call('GET', f'/api/decks/{deck}/publication', other).status_code == 404 and owned_publications(other) == []

    fresh = None
    if finish == 'the same revoke again':
        assert command(owner, deck, 'DELETE', key=key).json() == {'token': token, 'version': 1, 'revoked': True}
    elif finish == 'a new publish':
        fresh = command(owner, deck, title='New').json()['token']
    else:  # refused because the link is already revoked, which is only answered once its public copy is gone
        answer = by_link(owner, token, None if finish == 'a new revoke by link' else 'listed')
        assert (answer.status_code, answer.json()['detail']['code']) == (409, 'PUBLICATION_REVOKED')
    assert client.get(page).status_code == 404
    status = deck_status(owner, deck)
    assert (status['token'], status['projection_pending']) == (fresh, False)
    assert [row['token'] for row in owned_publications(owner)] == ([fresh] if fresh else [])
    # A late retry of the first revoke answers what it did and leaves the new link alone.
    assert command(owner, deck, 'DELETE', key=key).status_code == 200
    assert deck_status(owner, deck) == status
    if fresh:
        assert client.get(f'/api/public/decks/{fresh}').status_code == 200


def test_an_unfinished_unlisting_is_reported_and_making_it_unlisted_again_finishes_it(monkeypatch):
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 1})
    token = command(owner, deck).json()['token']
    assert by_link(owner, token, 'listed').status_code == 200
    with failing_public_writes(monkeypatch):
        assert by_link(owner, token, 'unlisted').status_code == 503
    assert stored_decks()['decks'][token]['visibility'] == 'listed'
    status = deck_status(owner, deck)
    assert (status['token'], status['visibility'], status['projection_pending']) == (token, 'unlisted', True)
    assert [row['projection_pending'] for row in owned_publications(owner)] == [True]
    assert by_link(owner, token, 'unlisted').status_code == 200
    assert stored_decks()['decks'][token]['visibility'] == 'unlisted'
    assert deck_status(owner, deck)['projection_pending'] is False


def test_corrupt_projection_returns_safe_unavailable_and_title_is_plain_text():
    from pathlib import Path
    owner, _, _, _, _, _ = fixture()
    deck = create(owner).json()['location']['id']
    for title in ('<script>secret</script>', 'https://example.test', 'x'*121, '   ', 'bad\nname'):
        assert command(owner, deck, title=title).status_code == 422
    token = command(owner, deck, title='Research & testing').json()['token']
    path = Path(os.environ['PUBLIC_PROJECTION_DIR']) / 'current.json'
    value = json.loads(path.read_text())
    value['decks'][token]['snapshot']['owner_id'] = owner
    path.write_text(json.dumps(value))
    response = client.get(f'/api/public/decks/{token}')
    assert response.status_code == 503
    assert owner not in response.text


@pytest.mark.parametrize('method', ['POST', 'PUT'])
def test_publishing_and_republishing_refuse_the_same_titles_and_write_nothing(method):
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 1})
    if method == 'PUT':
        assert command(owner, deck).status_code == 200
    before = deck_status(owner, deck), stored_decks()
    for title, code in REFUSED_ONCE_EACH:
        answer = command(owner, deck, method, title)
        assert (answer.status_code, answer.json()) == (422, {'detail': {'code': code}}), ascii(title)
    assert (deck_status(owner, deck), stored_decks()) == before
    for title in PUBLISHED:
        published = command(owner, deck, method, title)
        assert published.status_code == 200, ascii(title)
        assert client.get(f"/api/public/decks/{published.json()['token']}").json()['title'] == title
        method = 'PUT'


def test_a_title_from_before_the_rule_stays_until_the_deck_is_published_again(monkeypatch):
    owner, _, _, _, edition, _ = fixture()
    deck, taken_down = (create(owner, name).json()['location']['id'] for name in ('One', 'Two'))
    key, old = uuid4(), 'Cards at example.com'
    for made in (deck, taken_down):
        list_cards(owner, made, {edition: 1})
    with monkeypatch.context() as patch:
        patch.setattr(publish, 'check_title', lambda title: None)
        first = command(owner, deck, title=old, key=key)
        other = command(owner, taken_down, title=old).json()['token']
    token = first.json()['token']

    def shown():
        return client.get(f'/api/public/decks/{token}').json()['title'], stored_decks()['decks'][token]['visibility']
    assert shown() == (old, 'unlisted') and deck_status(owner, deck)['title'] == old
    assert by_link(owner, token, 'listed').status_code == 200 and shown() == (old, 'listed')
    with failing_public_writes(monkeypatch):
        assert by_link(owner, token, 'unlisted').status_code == 503
    assert by_link(owner, token, 'unlisted').status_code == 200 and shown() == (old, 'unlisted')
    assert deck_status(owner, deck)['projection_pending'] is False
    assert command(owner, taken_down, 'DELETE').status_code == 200
    assert client.get(f'/api/public/decks/{other}').status_code == 404

    refused = command(owner, deck, 'PUT', old)
    assert (refused.status_code, refused.json()) == (422, {'detail': {'code': ADDRESS}}) and shown() == (old, 'unlisted')
    assert command(owner, deck, title=old, key=key).json() == first.json()
    assert command(owner, deck, 'PUT', 'Cards').json() == {'token': token, 'version': 2, 'revoked': False}
    assert shown() == ('Cards', 'unlisted')


def test_missing_store_does_not_silently_discard_previously_published_objects():
    from pathlib import Path
    owner, _, _, _, _, _ = fixture()
    deck = create(owner).json()['location']['id']
    command(owner, deck)
    (Path(os.environ['PUBLIC_PROJECTION_DIR']) / 'current.json').unlink()
    assert command(owner, deck, 'PUT').status_code == 503


def test_cross_owner_commands_are_not_found_even_during_public_storage_outage():
    from pathlib import Path
    owner, other, _, _, _, _ = fixture()
    deck = create(owner).json()['location']['id']
    (Path(os.environ['PUBLIC_PROJECTION_DIR']) / 'current.json').unlink()
    assert command(other, deck).status_code == 404
    assert command(other, str(uuid4())).status_code == 404


def test_private_and_public_checks_share_rules_without_private_identity_serialization():
    import psycopg
    owner,_,_,_,edition,generation=fixture()
    deck=create(owner,'Private rules fixture').json()['location']['id']
    list_cards(owner,deck,{edition:5})
    # Both read the Basic Energy card attribute (migration 030).
    for basic_energy,status in [(False,'over_limit'),(None,'unresolved'),(True,'basic_energy_exempt')]:
        with psycopg.connect(os.environ['DATABASE_URL']) as conn:
            conn.execute('UPDATE catalog_derived_attribute SET basic_energy=%s WHERE printing_id=(SELECT printing_id FROM catalog_edition WHERE id=%s)',(basic_energy,edition))
        # Publication checks the Deck List, so the private Deck List checks are the comparison.
        private=call('GET',f'/api/decks/{deck}',owner).json()['deck_list_checks']
        publication=command(owner,deck,'POST' if basic_energy is False else 'PUT').json()
        public=client.get(f"/api/public/decks/{publication['token']}").json()['checks']
        expected={'size_status':'shortage','shortage':'55','excess':'0'}
        assert {key:private[key] for key in expected}==expected
        assert {key:public[key] for key in expected}==expected
        assert private['identities'][0]['status']==public['identities'][0]['status']==status
        assert set(public['identities'][0])=={'name','quantity','status'}
        assert private['identities'][0]['identity_id'] not in json.dumps(public)


def test_public_snapshot_uses_public_art_for_stored_art(monkeypatch, tmp_path):
    import psycopg
    from app.core.art.public import write_pointer
    from app.core.art.store import join_warmups
    monkeypatch.setenv('ART_STORE_DIR', str(tmp_path / 'art'))
    owner, _, _, _, edition, _ = fixture()
    deck = create(owner).json()['location']['id']
    list_cards(owner, deck, {edition: 3})
    token = command(owner, deck).json()['token']
    join_warmups()
    from pathlib import Path
    import json
    path_to_store = Path(os.environ['PUBLIC_PROJECTION_DIR']) / 'current.json'
    state = json.loads(path_to_store.read_text())
    state['decks'][token]['snapshot']['identities'][0]['editions'][0]['image_url'] = 'https://example.test/card.jpg'
    path_to_store.write_text(json.dumps(state))
    path = f'/api/public/decks/{token}'
    original = client.get(path).json()['identities'][0]['editions'][0]
    ref = original['printing_ref']
    for size in ('small', 'large'):
        write_pointer(ref, size, storage_key=f'tcgdex/{size}/test', sha256='a'*64, content_type='image/webp')
    def forbidden(*args, **kwargs):
        raise AssertionError('public snapshot opened PostgreSQL')
    with monkeypatch.context() as patch:
        patch.setattr(psycopg, 'connect', forbidden)
        patch.setenv('DATABASE_URL', 'postgresql://unreachable:1/private')
        row = client.get(path).json()['identities'][0]['editions'][0]
        for key in ('image_url', 'large_image_url'):
            assert row[key].startswith('/api/public/art/')
            assert 'assets.tcgdex.net' not in row[key] and 'tcgplayer-cdn' not in row[key]
    from app.core.art.public import delete_pointer
    for size in ('small', 'large'):
        delete_pointer(ref, size)
    assert client.get(path).json()['identities'][0]['editions'][0] == original
    legacy_snapshot(token)
    with monkeypatch.context() as patch:
        patch.setattr(psycopg, 'connect', forbidden)
        assert client.get(path).json()['identities'][0]['editions'][0]['image_url'] == original['image_url']
