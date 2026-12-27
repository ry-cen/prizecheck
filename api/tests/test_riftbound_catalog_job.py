"""The Riftbound catalog job (#923): scripts/riftbound_catalog_job.py loads TCGCSV's category 89, whole or not at all.

A synthetic TCGCSV answers through httpx.MockTransport, so nothing reaches the network. The job writes to a disposable
database migrated with the real Riftbound track, and its cards are read back over the Catalog API.
"""
import json
import os
import shutil
import subprocess
import sys
import threading

import httpx
import psycopg
import pytest

from app.games.riftbound.catalog import job, plan, review, tcgcsv
from test_core_baseline import admin, databases  # noqa: F401
from test_riftbound_catalog_assess import envelope
from test_riftbound_catalog_plan import price, product
from test_riftbound_catalog_read_api import entry  # noqa: F401
from test_riftbound_ingest_to_catalog import api, migrated, state, writer_conn  # noqa: F401
from test_riftbound_migrate import ROOT

CONTACT = 'contact@example.invalid'
make_client = tcgcsv.make_client


def group(gid):
    return {'groupId': gid, 'name': f'Synthetic Set {gid}', 'categoryId': 89}


class Tcgcsv:
    """Two groups and three cards. `answers` maps a path to a payload, bytes, a status, an exception or a callable."""

    def __init__(self):
        self.requests, self.agents, self.waits, self.answers = [], set(), [], {}
        self.publish('2026-01-01T20:05:45+0000')
        self.answers['/tcgplayer/89/groups'] = envelope([group(900), group(901)], totalItems=2)
        self.group(900, [product(9000001, '001', 900, 'Synthetic Alpha'), product(9000002, '002', 900, 'Synthetic Beta')],
                   [price(9000001, 'Normal'), price(9000001, 'Foil'), price(9000002, 'Normal')])
        self.group(901, [product(9000011, '001', 901, 'Synthetic Zeta')], [price(9000011, 'Foil')])

    def publish(self, stamp):
        self.answers['/last-updated.txt'] = stamp.encode()

    def group(self, gid, products, prices):
        self.answers[f'/tcgplayer/89/{gid}/products'] = envelope(products)
        self.answers[f'/tcgplayer/89/{gid}/prices'] = envelope(prices)

    def next_day(self):
        """A newer snapshot with one more card, so a run that wrote anything would show it."""
        self.publish('2999-01-01T20:05:45+0000')
        self.group(901, [product(9000011, '001', 901, 'Synthetic Zeta'), product(9000012, '002', 901, 'Synthetic Eta')],
                   [price(9000011, 'Foil'), price(9000012, 'Foil')])

    def handle(self, request):
        self.requests.append(request.url.path)
        self.agents.add(request.headers['user-agent'])
        answer = self.answers[request.url.path]
        if callable(answer):
            answer = answer()
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, httpx.Response):
            return answer
        if isinstance(answer, int):
            return httpx.Response(answer)
        return httpx.Response(200, content=answer if isinstance(answer, bytes) else json.dumps(answer).encode())


@pytest.fixture
def source(monkeypatch):
    fake = Tcgcsv()
    monkeypatch.setenv('SCANNER_INDEX_CONTACT', CONTACT)
    monkeypatch.setattr(tcgcsv, 'make_client', lambda contact: make_client(contact, httpx.MockTransport(fake.handle)))
    monkeypatch.setattr(tcgcsv, 'sleep', fake.waits.append)
    return fake


FIRST = [('Synthetic Alpha', '900', '001', 'foil'), ('Synthetic Alpha', '900', '001', 'normal'),
         ('Synthetic Beta', '900', '002', 'normal'), ('Synthetic Zeta', '901', '001', 'foil')]


def test_a_first_run_shows_the_accepted_editions_in_the_catalog_and_prints_a_summary(api, source, capsys):  # noqa: F811
    source.answers['/tcgplayer/89/901/products']['results'] += [
        product(9000013, '009', 901, 'Synthetic Held A'), product(9000014, '009', 901, 'Synthetic Held B'),
        product(9000015, 'T01', 901, 'Synthetic Token', **{'Card Type': 'Token'}),
        {**product(9000016, None, 901, 'Synthetic Booster Pack'), 'extendedData': []}]
    assert job.main([]) == 0
    assert api.shown() == FIRST
    assert source.requests == ['/last-updated.txt', '/tcgplayer/89/groups', '/tcgplayer/89/900/products',
                               '/tcgplayer/89/900/prices', '/tcgplayer/89/901/products', '/tcgplayer/89/901/prices',
                               '/last-updated.txt']
    assert source.waits == [0.1] * 7 and source.agents == {f'PrizeCheck-riftbound/1 (+{CONTACT})'}
    assert capsys.readouterr().out.splitlines() == [
        'riftbound-catalog: cards: 3 accepted, 2 held for review, 1 left out as tokens, '
        '1 left out as sealed products, 0 retired, 0 missing from the source and kept',
        'riftbound-catalog: held for review, by first reason: number shared with another product 2',
        'riftbound-catalog: review reasons (a card can have several): duplicate_number_pending 2',
        'riftbound-catalog: Catalog revision 1 (new): 3 cards, 4 Editions; 2 of 2 listed groups accepted',
        'riftbound-catalog: prices: 4 stored, 0 listed with no market price']


def test_a_second_run_with_the_same_data_changes_nothing(api, source, migrated, capsys):  # noqa: F811
    assert job.main([]) == 0
    loaded, shown = state(migrated), api.everything()
    source.requests.clear()
    assert job.main([]) == 0
    assert source.requests == ['/last-updated.txt']  # nothing new since the last load, so nothing is downloaded
    out = capsys.readouterr().out
    assert 'no change' in out and 'After a release that changes how cards are read, run the job with --force' in out
    assert job.main(['--force']) == 0
    assert len(source.requests) == 8 and 'Catalog revision 1 (unchanged)' in capsys.readouterr().out
    assert state(migrated) == loaded and api.everything() == shown


def test_a_decision_loads_its_card_on_the_next_run_and_then_nothing_is_new(api, source, writer_conn, capsys):  # noqa: F811
    source.answers['/tcgplayer/89/901/products']['results'] += [
        product(9000013, '009', 901, 'Synthetic Theta (Mystery Art)'), product(9000014, '010', 901, 'Synthetic Iota (Mystery Art)')]
    assert job.main([]) == 0 and api.shown() == FIRST
    held = dict(writer_conn.execute('SELECT source_id,card_sha256 FROM riftbound_held_card').fetchall())
    writer_conn.commit()
    review.decide(writer_conn, '9000013', held['9000013'], 'accept', 'A note.')
    review.decide(writer_conn, '9000014', held['9000014'], 'reject', 'A note.')
    writer_conn.commit()
    capsys.readouterr()
    assert job.main([]) == 0
    assert api.shown() == sorted([*FIRST, ('Synthetic Theta (Mystery Art)', '901', '009', 'unspecified')])
    out = capsys.readouterr().out
    assert 'cards: 4 accepted, 0 held for review' in out
    assert 'by the owner: 1 of the accepted cards accepted, 1 rejected and not held' in out
    source.requests.clear()
    assert job.main([]) == 0 and source.requests == ['/last-updated.txt']


def test_a_forced_run_shows_the_metal_finish_and_every_run_names_a_card_with_a_second_edition(
        api, source, migrated, monkeypatch, capsys):  # noqa: F811
    one, two = 'Synthetic Eta (Metal) (Best Of)', 'Synthetic Theta (Metal) (Prize Wall)'
    source.group(901, [product(9000011, '001', 901, one), product(9000012, '002', 901, two)],
                 [price(9000011, 'Foil'), price(9000012, 'Normal'), price(9000012, 'Foil')])
    with monkeypatch.context() as earlier:
        earlier.setattr(plan, 'label_finish', lambda name: None)  # as a release before #1006 loaded them
        assert job.main([]) == 0
    assert api.shown(set='901') == [(one, '901', '001', 'foil'), (two, '901', '002', 'foil'), (two, '901', '002', 'normal')]
    first = state(migrated)
    # The source has published nothing new, so only a forced run reads the cards again.
    assert job.main([]) == 0 and state(migrated) == first
    capsys.readouterr()
    for revision in ('2 (new)', '2 (unchanged)'):
        assert job.main(['--force']) == 0
        out = capsys.readouterr().out
        assert f'Catalog revision {revision}' in out
        assert ('riftbound-catalog: cards with more than one Edition although their labels name one finish; every Edition '
                f'was kept: {two} (product 9000012)\n') in out
    assert api.shown(set='901') == [(one, '901', '001', 'metal'), (two, '901', '002', 'foil'), (two, '901', '002', 'normal')]


def test_a_newer_snapshot_adds_its_cards(api, source, migrated):  # noqa: F811
    assert job.main([]) == 0
    source.next_day()
    assert job.main([]) == 0
    assert ('Synthetic Eta', '901', '002', 'foil') in api.shown() and state(migrated)[1] == 2


@pytest.mark.parametrize('count', [{'totalItems': 2}, {}], ids=['counted', 'without a count'])
def test_a_group_tcgcsv_stops_listing_keeps_its_cards_while_the_rest_loads(api, source, migrated, capsys, count):  # noqa: F811
    listed = '/tcgplayer/89/groups'
    source.answers[listed] = envelope([group(900), group(901), group(903)], totalItems=3)
    source.group(903, [], [])
    assert job.main([]) == 0 and api.shown() == FIRST
    capsys.readouterr()

    source.publish('2999-01-01T20:05:45+0000')
    source.answers[listed] = envelope([group(900), group(902)], **count)
    source.group(902, [product(9000021, '001', 902, 'Synthetic Theta')], [price(9000021, 'Normal')])
    source.requests.clear()
    assert job.main([]) == 0
    assert not [path for path in source.requests if '/901/' in path or '/903/' in path]
    shown = sorted([*FIRST, ('Synthetic Theta', '902', '001', 'normal')])
    assert api.shown() == shown
    dropped = ['riftbound-catalog: group 901 (Synthetic Set 901) is no longer listed by TCGCSV; cards kept: 1',
               'riftbound-catalog: group 903 is no longer listed by TCGCSV; cards kept: 0']
    assert capsys.readouterr().out.splitlines() == [
        'riftbound-catalog: cards: 3 accepted, 0 held for review, 0 left out as tokens, 0 left out as sealed products, 0 retired, '
        '0 missing from the source and kept', *dropped,
        'riftbound-catalog: Catalog revision 2 (new): 4 cards, 5 Editions; 2 of 2 listed groups accepted',
        'riftbound-catalog: prices: 4 stored, 0 listed with no market price']

    loaded, served = state(migrated), api.everything()
    source.publish('2999-01-02T20:05:45+0000')
    assert job.main([]) == 0
    out = capsys.readouterr().out.splitlines()
    assert out[1:3] == dropped and 'Catalog revision 2 (unchanged)' in out[3]
    assert state(migrated) == loaded and api.everything() == served

    source.answers[listed] = envelope([group(900), group(901), group(902)], totalItems=3)
    source.publish('2999-01-03T20:05:45+0000')
    source.group(901, [product(9000011, '001', 901, 'Synthetic Zeta'), product(9000012, '002', 901, 'Synthetic Eta')],
                 [price(9000011, 'Foil'), price(9000012, 'Foil')])
    assert job.main([]) == 0
    assert api.shown() == sorted([*shown, ('Synthetic Eta', '901', '002', 'foil')])


def moved():
    """last-updated.txt that names a later snapshot each time it is read."""
    days = iter(range(1, 9))
    return lambda: f'2999-01-0{next(days)}T20:05:45+0000'.encode()


BROKEN = {
    'group download fails': ('/tcgplayer/89/901/products', 500, '/tcgplayer/89/901/products failed (500)'),
    'price download fails': ('/tcgplayer/89/901/prices', 404, '/tcgplayer/89/901/prices failed (404)'),
    'connection drops': ('/tcgplayer/89/901/products', httpx.ReadError('synthetic'), 'failed (no answer)'),
    'cut off JSON': ('/tcgplayer/89/901/products', b'{"success": true, "errors": [], "results": [{"prod', 'not valid JSON'),
    'nested JSON': ('/tcgplayer/89/901/products', b'[' * 200_000, 'not valid JSON'),
    'HTML instead of JSON': ('/tcgplayer/89/901/prices', b'<html>', 'not valid JSON'),
    'oversized answer': ('/tcgplayer/89/901/products', b' ' * (tcgcsv.MAX_BYTES + 1), 'larger than'),
    'reported failure': ('/tcgplayer/89/901/products', {'success': False, 'results': []}, 'incomplete: response_not_success'),
    'fewer products than counted': ('/tcgplayer/89/901/products', envelope([], totalItems=2), 'incomplete: total_items_mismatch'),
    'group list fails': ('/tcgplayer/89/groups', 503, '/tcgplayer/89/groups failed (503)'),
    'fewer groups than counted': ('/tcgplayer/89/groups', envelope([group(900), group(901)], totalItems=3), 'every group it counts'),
    'loaded group cut off the list': ('/tcgplayer/89/groups', envelope([group(900)], totalItems=2), 'every group it counts'),
    'empty group list': ('/tcgplayer/89/groups', envelope([]), 'lists no group'),
    'empty group list that counts none': ('/tcgplayer/89/groups', envelope([], totalItems=0), 'lists no group'),
    'group listed twice': ('/tcgplayer/89/groups', envelope([group(900), group(901), group(901)]), 'lists a group twice'),
    'no publication time': ('/last-updated.txt', b'<html>', 'not a time with a zone'),
    'new data during the run': ('/last-updated.txt', moved(), 'published new data during the download'),
}


@pytest.mark.parametrize('case', BROKEN)
def test_a_failed_or_partial_download_keeps_the_active_catalog_and_exits_nonzero(api, source, migrated, capsys, case):  # noqa: F811
    assert job.main([]) == 0
    loaded, shown = state(migrated), api.everything()
    source.next_day()
    path, answer, message = BROKEN[case]
    source.answers[path] = answer
    capsys.readouterr()
    assert job.main([]) == 2
    out = capsys.readouterr().out
    assert out.startswith('riftbound-catalog: nothing was changed: ') and message in out
    assert state(migrated) == loaded and api.everything() == shown


def test_a_failed_first_run_leaves_the_catalog_empty_and_the_next_run_loads_it(api, source, migrated):  # noqa: F811
    good = source.answers['/tcgplayer/89/901/products']
    source.answers['/tcgplayer/89/901/products'] = 500
    assert job.main([]) == 2
    assert state(migrated) == (None, 0) and api.get('/api/catalog/editions')['catalog_empty'] is True
    source.answers['/tcgplayer/89/901/products'] = good
    assert job.main([]) == 0
    assert api.shown() == FIRST


def test_a_redirect_is_refused(source, migrated, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', migrated)
    source.answers['/moved'] = source.answers['/tcgplayer/89/groups']
    source.answers['/tcgplayer/89/groups'] = httpx.Response(302, headers={'location': 'https://elsewhere.invalid/moved'})
    assert job.main([]) == 2
    assert '/tcgplayer/89/groups failed (302)' in capsys.readouterr().out
    assert source.requests == ['/last-updated.txt', '/tcgplayer/89/groups'] and state(migrated) == (None, 0)


def test_a_busy_source_is_tried_again_more_slowly(api, source):  # noqa: F811
    good, busy = source.answers['/tcgplayer/89/groups'], iter([429, 503])
    source.answers['/tcgplayer/89/groups'] = lambda: next(busy, good)
    assert job.main([]) == 0
    assert source.waits[:5] == [0.1, 0.1, 1, 4, 0.1]


def test_a_group_that_arrived_whole_but_is_unusable_is_held_alone(api, source, capsys):  # noqa: F811
    source.answers['/tcgplayer/89/901/products'] = envelope([product(9000011, '001', 999, 'Synthetic Zeta')])
    assert job.main([]) == 0
    assert api.shown() == FIRST[:3]
    assert 'riftbound-catalog: group 901 held: invalid_id' in capsys.readouterr().out.splitlines()


def test_a_run_that_accepts_no_group_exits_nonzero(source, migrated, monkeypatch):  # noqa: F811
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', migrated)
    for gid in (900, 901):
        source.answers[f'/tcgplayer/89/{gid}/products'] = envelope([product(9000011, '001', 999, 'Synthetic Zeta')])
    assert job.main([]) == 2
    assert state(migrated) == (None, 0)


def test_a_second_run_at_the_same_time_stops_without_a_request(api, source, capsys):  # noqa: F811
    good, downloading, finish = source.answers['/tcgplayer/89/groups'], threading.Event(), threading.Event()

    def slow():
        downloading.set()
        assert finish.wait(30)
        return good

    source.answers['/tcgplayer/89/groups'] = slow
    codes = []
    first = threading.Thread(target=lambda: codes.append(job.main([])))
    first.start()
    try:
        assert downloading.wait(30)
        before = list(source.requests)
        assert job.main([]) == 3
        assert source.requests == before and 'another run is loading the catalog' in capsys.readouterr().out
    finally:
        finish.set()
        first.join(30)
    assert codes == [0] and api.shown() == FIRST


def test_a_run_stopped_by_a_lease_says_the_run_that_took_it_may_have_been_interrupted(source, migrated, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', migrated)
    with psycopg.connect(migrated) as conn:
        conn.execute("INSERT INTO catalog_run(id,phase,lease_until) VALUES (gen_random_uuid(),'promoting',now()+interval '9 minutes')")
    assert job.main([]) == 3
    out = capsys.readouterr().out
    assert 'an interrupted run, or a writer other than this job, still holds the catalog' in out
    assert 'another run is loading' not in out and state(migrated) == (None, 0)


def test_a_summary_that_fails_after_the_load_is_saved_does_not_fail_the_run(api, source, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(job, 'summarise', lambda *_: {}['synthetic'])
    assert job.main([]) == 0
    out = capsys.readouterr().out
    assert 'Catalog revision 1 (new) is in place, but the summary failed (KeyError)' in out
    assert 'nothing was changed' not in out and api.shown() == FIRST


def test_an_internal_error_is_not_reported_as_a_database_failure(source, migrated, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', migrated)
    source.answers['/tcgplayer/89/901/products'] = KeyError('synthetic')
    assert job.main([]) == 4
    out, err = capsys.readouterr()
    assert 'nothing was changed: the job itself failed' in out and 'database' not in out
    assert "KeyError: 'synthetic'" in err and state(migrated) == (None, 0)


@pytest.fixture
def public(tmp_path, monkeypatch):
    """The public folder's setting, with a way to make the folder impossible to write and back."""
    class Public:
        blocked, folder = tmp_path / 'volume', tmp_path / 'volume/public'

        def fail(self):
            shutil.rmtree(self.blocked, ignore_errors=True)
            self.blocked.write_text('a file where the folder should be')

        def mend(self):
            self.blocked.unlink()

        def amounts(self):
            """{card name's key: {finish: amount}} of the public card file."""
            document, found = json.loads((self.folder / 'cards.json').read_text()), {}
            for edition in document['editions'].values():
                found.setdefault(document['printings'][edition['printing_ref']]['card'], {})[edition['finish']] = edition['amount']
            return found
    monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', str(Public.folder))
    return Public()


LOADED = {'synthetic alpha': {'normal': '2', 'foil': '2'}, 'synthetic beta': {'normal': '2'}, 'synthetic zeta': {'foil': '2'}}


def test_a_load_writes_the_public_card_file_after_its_prices(api, source, public, capsys):  # noqa: F811
    assert job.main([]) == 0 and public.amounts() == LOADED
    assert 'public card file' not in capsys.readouterr().out
    source.next_day()
    source.answers['/tcgplayer/89/901/prices'] = envelope([price(9000011, 'Foil', 3), price(9000012, 'Foil', 4)])
    assert job.main([]) == 0
    assert public.amounts() == {**LOADED, 'synthetic zeta': {'foil': '3'}, 'synthetic eta': {'foil': '4'}}


def test_a_failed_public_file_costs_no_card_or_price_and_is_tried_again_when_nothing_is_new(
        api, source, migrated, public, capsys):  # noqa: F811
    public.fail()
    assert job.main([]) == 6
    lines = capsys.readouterr().out.splitlines()
    assert lines[-1] == ('riftbound-catalog: the cards and prices are in place, but the public card file was not written '
                         '(NotADirectoryError); the next run tries again')
    assert api.shown() == FIRST and 'riftbound-catalog: prices: 4 stored, 0 listed with no market price' in lines
    source.requests.clear()
    assert job.main([]) == 6 and source.requests == ['/last-updated.txt']  # the source has published nothing new
    out = capsys.readouterr().out
    assert 'no change' in out and 'the public card file was not written' in out.splitlines()[-1]
    public.mend()
    assert job.main([]) == 0 and public.amounts() == LOADED


def test_when_the_prices_and_the_public_file_both_fail_the_last_line_names_both(api, source, public, monkeypatch, capsys):  # noqa: F811
    def broken(*_):
        raise psycopg.OperationalError('synthetic')
    public.fail()
    with monkeypatch.context() as patch:
        patch.setattr(job.prices, 'store', broken)
        assert job.main([]) == 5
        last = capsys.readouterr().out.splitlines()[-1]
        assert 'not all prices were stored' in last and 'the public card file was not written' in last
        public.mend()
        assert job.main([]) == 5  # the file is written with the prices there are
    assert api.shown() == FIRST and public.amounts()['synthetic beta'] == {'normal': None}
    assert job.main([]) == 0 and public.amounts() == LOADED


def test_a_run_that_accepts_no_group_still_writes_the_file_and_keeps_its_exit_code(api, source, public, capsys):  # noqa: F811
    public.fail()
    assert job.main([]) == 6
    public.mend()
    source.publish('2999-01-01T20:05:45+0000')
    for gid in (900, 901):
        source.answers[f'/tcgplayer/89/{gid}/products'] = envelope([product(9000011, '001', 999, 'Synthetic Zeta')])
    assert job.main([]) == 2 and public.amounts() == LOADED
    public.fail()
    capsys.readouterr()
    assert job.main([]) == 2 and 'no group was accepted, and the public card file was not written' in capsys.readouterr().out


def test_a_bug_in_the_public_file_costs_no_card_either(api, source, public, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(job.cards, 'write', lambda: {}['synthetic'])
    assert job.main([]) == 6
    out, err = capsys.readouterr()
    assert '(KeyError)' in out.splitlines()[-1] and 'nothing was changed' not in out and "KeyError: 'synthetic'" in err
    assert api.shown() == FIRST


@pytest.mark.parametrize('value', [None, ''], ids=['unset', 'empty'])
def test_without_a_public_folder_the_job_runs_as_before(api, source, monkeypatch, tmp_path, capsys, value):  # noqa: F811
    monkeypatch.chdir(tmp_path)
    if value is None:
        monkeypatch.delenv('RIFTBOUND_PUBLIC_DIR', raising=False)
    else:
        monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', value)
    assert job.main([]) == 0 and job.main([]) == 0
    assert 'public' not in capsys.readouterr().out and list(tmp_path.iterdir()) == []


def test_help_says_when_to_use_force(capsys):
    with pytest.raises(SystemExit) as stopped:
        job.main(['--help'])
    assert stopped.value.code == 0
    assert 'after a release that changes how cards are read' in ' '.join(capsys.readouterr().out.split())


def script(**env):
    kept = {name: value for name, value in os.environ.items()
            if name not in ('DATABASE_URL', 'RIFTBOUND_DATABASE_URL', 'SCANNER_INDEX_CONTACT', 'OWNER_EMAIL')}
    run = subprocess.run([sys.executable, str(ROOT / 'scripts/riftbound_catalog_job.py')], env={**kept, **env},
                         capture_output=True, text=True, cwd=ROOT)
    assert 'Traceback' not in run.stderr
    return run.returncode, run.stdout


def test_the_script_needs_a_contact_and_the_riftbound_database():
    code, out = script(RIFTBOUND_DATABASE_URL='postgresql://127.0.0.1:1/none')
    assert code == 2 and 'SCANNER_INDEX_CONTACT is not set' in out
    # Pokémon's database is never a fallback, and no message carries a URL or the contact.
    for env, reason in (({}, 'RIFTBOUND_DATABASE_URL is not set'),
                        ({'RIFTBOUND_DATABASE_URL': 'postgresql://user:hidden@127.0.0.1:1/none'}, '(OperationalError)')):
        code, out = script(SCANNER_INDEX_CONTACT=CONTACT, DATABASE_URL='postgresql://127.0.0.1:1/pokemon', **env)
        assert code == 1 and reason in out
        assert 'hidden' not in out and CONTACT not in out
