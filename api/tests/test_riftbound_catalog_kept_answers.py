"""The sets and facets each API process keeps (#1080) are never older than the last finished load."""
import threading

import psycopg
import pytest

from app.games.riftbound.catalog import browse, writer
from riftbound_counts import counter, restore_counter
from test_core_baseline import admin, databases  # noqa: F401
from test_riftbound_catalog_plan import price, product, pull
from test_riftbound_catalog_read_api import RB_SECRET, Client, entry, signed  # noqa: F401
from test_riftbound_migrate import ROOT, migrate

PATHS = ('/api/catalog/sets', '/api/catalog/facets')
UNIT = product(**{'Card Type': 'Unit', 'Domain': 'Fury'})
SPELL = product(9000002, '002', gid=901, **{'Card Type': 'Spell', 'Domain': 'Calm'})


@pytest.fixture
def rb(databases, entry, monkeypatch):  # noqa: F811
    url = databases()
    migrate(ROOT, url)
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', url)
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', RB_SECRET)
    monkeypatch.setattr(browse, '_kept', {})
    previous = counter.set_writer(None)
    try:
        yield Client(entry.app, url)
    finally:
        restore_counter(previous)


@pytest.fixture
def worked_out(monkeypatch):
    """The answers worked out from the Catalog's rows, in order; one given from memory isn't here."""
    done = []
    for name in ('_read_sets', '_read_facets'):
        real = getattr(browse, name)
        monkeypatch.setattr(browse, name, lambda conn, name=name, real=real: done.append(name) or real(conn))
    return done


def load(rb, *products):
    with psycopg.connect(rb.url) as conn:
        return writer.apply_run(conn, [pull([p], [price(p['productId'])], gid=p['groupId']) for p in products])


def sql(rb, statement):
    with psycopg.connect(rb.url) as conn:
        return conn.execute(statement).rowcount


def types(rb):
    return rb.get('/api/catalog/facets').json()['card_types']


def set_ids(rb):
    return [found['id'] for found in rb.get('/api/catalog/sets').json()]


def test_an_answer_is_worked_out_once_and_given_to_every_collector(rb, worked_out):
    load(rb, UNIT)
    for path in PATHS:
        first, *others = [rb.http.get(path, headers=signed('GET', path, user=user)) for user in ('ash', 'ash', 'misty')]
        assert first.status_code == 200 and all(other.content == first.content for other in others)
        assert rb.http.get(path).status_code == 401  # a kept answer still needs a signed-in collector
    assert worked_out == ['_read_sets', '_read_facets']


def test_a_load_shows_on_the_next_request_in_every_process(rb, monkeypatch):
    load(rb, UNIT)
    processes = [{}, {}]  # what each of two API processes keeps

    def answers():
        for kept in processes:
            monkeypatch.setattr(browse, '_kept', kept)
            yield set_ids(rb), types(rb)
    assert list(answers()) == [(['900'], ['Unit'])] * 2
    assert load(rb, UNIT, SPELL).promoted
    assert list(answers()) == [(['900', '901'], ['Spell', 'Unit'])] * 2


def test_a_load_that_changes_only_facts_shows_though_the_revision_stays(rb):
    first = load(rb, UNIT)
    # What an earlier release read from the same card: the next load corrects the facts and accepts no new generation.
    sql(rb, "UPDATE riftbound_card_facts SET card_types='{Gear}', domains='{}'")
    assert types(rb) == ['Gear']
    again = load(rb, UNIT)
    assert not again.promoted and again.revision == first.revision
    assert types(rb) == ['Unit'] and rb.get('/api/catalog/facets').json()['domains'] == ['Fury']


def test_a_new_set_code_shows_without_a_load(rb):
    load(rb, UNIT)
    assert rb.get('/api/catalog/sets').json()[0]['code'] == ''
    sql(rb, "INSERT INTO catalog_set_code(set_id, code) VALUES ('900', 'SYN')")
    assert rb.get('/api/catalog/sets').json()[0]['code'] == 'SYN'


def test_an_answer_read_across_a_load_is_not_kept_as_the_new_catalogs(rb, monkeypatch):
    load(rb, UNIT)
    real, loaded = browse._read_facets, []

    def read_while_a_load_finishes(conn):
        if not loaded:
            loader = threading.Thread(target=lambda: loaded.append(load(rb, UNIT, SPELL)))
            loader.start()
            loader.join()
        return real(conn)
    monkeypatch.setattr(browse, '_read_facets', read_while_a_load_finishes)
    assert types(rb) == ['Unit']  # its own snapshot, from before the load
    assert loaded[0].promoted
    assert types(rb) == ['Spell', 'Unit']


def test_only_the_latest_answers_are_kept(rb):
    for products in ((UNIT,), (UNIT, SPELL)):
        load(rb, *products)
        set_ids(rb), types(rb)
    assert browse._kept.keys() == {'sets', 'facets'}
