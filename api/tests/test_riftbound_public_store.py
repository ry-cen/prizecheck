"""Riftbound's public folder against its database (#1084): the off switch, rebuilding a lost folder, and a restore that can't
bring back what a collector took down.

Publications are made with the shared publishing commands and a small snapshot of their own, because these steps never look
inside one. The publish routes are tested in test_riftbound_publications.py. A backup is a real copy of the database, and a
restore points Riftbound at that copy.
"""
import importlib.util
import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Literal
from uuid import uuid4

import psycopg
import pytest
from fastapi import HTTPException
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row
from pydantic import BaseModel

from app.core.publications.public_projection import FilePublicProjection, ProjectionUnavailable
from app.core.publications.publish import PublishCommand, RevokeCommand, VisibilityCommand, mutate
from app.games.riftbound import db
from app.games.riftbound.publications import cards, rebuild, store
from test_core_baseline import admin  # noqa: F401
from test_riftbound_catalog_track import databases, fresh  # noqa: F401
from test_riftbound_migrate import ROOT, data

BACKUP = '20261226T030000Z-riftbound.dump'
OWNER = 'planted-account'


class Snapshot(BaseModel):
    game: Literal['riftbound']
    title: str
    version: int
    cards: list[str]


@pytest.fixture
def copy(admin, fresh):  # noqa: F811
    """copy(url) makes a whole copy of a database, as a backup restored elsewhere is."""
    made = []

    def make(url):
        name = 'tcg_rb_copy_' + uuid4().hex
        with psycopg.connect(admin, autocommit=True) as conn:
            conn.execute(sql.SQL('CREATE DATABASE {} TEMPLATE {}').format(
                sql.Identifier(name), sql.Identifier(conninfo_to_dict(url)['dbname'])))
        made.append(name)
        return make_conninfo(admin, dbname=name)
    yield make
    with psycopg.connect(admin, autocommit=True) as conn:
        for name in made:
            conn.execute(sql.SQL('DROP DATABASE IF EXISTS {} WITH (FORCE)').format(sql.Identifier(name)))


class Site:
    """One collector's Riftbound: its database now, its public folder and the owner's scripts."""

    def __init__(self, url, folder, monkeypatch, capsys):
        self.folder, self.monkeypatch, self.capsys, self.decks = folder, monkeypatch, capsys, {}
        self.titles = set()
        monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', str(folder))
        self.use(url)
        self.query('INSERT INTO inventory_owner(user_id) VALUES (%s)', OWNER)

    def use(self, url):
        self.url = url
        self.monkeypatch.setenv('RIFTBOUND_DATABASE_URL', url)

    def query(self, statement, *args):
        with psycopg.connect(self.url, row_factory=dict_row) as conn:
            cursor = conn.execute(statement, args)
            return cursor.fetchall() if cursor.description else None

    def command(self, action, command, deck):
        return mutate(deck, command, OWNER, action, connect=db.connect, open_store=store.open_store,
                      allow=lambda *_: None, legal=lambda *_: 'standard', snapshot_model=Snapshot,
                      snapshot=lambda conn, owner, deck, title, version, target: {
                          'game': 'riftbound', 'title': title, 'version': version, 'cards': [f'card of {title}']})

    def publish(self, title, action='publish', deck=None):
        """Publish a new Deck, or republish one, and return its token."""
        self.titles.add(title)
        if deck is None:
            deck = uuid4()
            self.query("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,%s,'deck')", deck, OWNER, f'private {title}')
        token = self.command(action, PublishCommand(title=title, idempotency_key=uuid4()), deck)['token']
        self.decks[token] = deck
        return token

    def show(self, token, visibility='listed'):
        self.command('visibility', VisibilityCommand(visibility=visibility, idempotency_key=uuid4()), self.decks[token])

    def revoke(self, token):
        self.command('revoke', RevokeCommand(idempotency_key=uuid4()), self.decks[token])

    def undelivered(self, *commands):
        """Run commands that the database saves and the public file never gets, as when the process dies in between."""
        current = (self.folder / 'current.json').read_bytes()
        [row] = self.query('SELECT max(sequence) AS newest FROM publication_command')
        for command in commands:
            command()
        (self.folder / 'current.json').write_bytes(current)
        self.query('UPDATE publication_command SET projected=false WHERE sequence>%s', row['newest'])
        assert self.waiting() == len(commands)

    def waiting(self):
        return self.query('SELECT count(*) AS n FROM publication_command WHERE NOT projected')[0]['n']

    def file(self):
        """{title: visibility} of the Decks in current.json, and their cards belong to the title."""
        records = json.loads((self.folder / 'current.json').read_text())['decks'].values()
        assert all(record['snapshot']['cards'] == [f"card of {record['snapshot']['title']}"] for record in records)
        return {record['snapshot']['title']: record['visibility'] for record in records}

    def bytes(self):
        return {path.name: path.read_bytes() for path in self.folder.iterdir() if not path.name.endswith('.lock')}

    def publications(self):
        return {row['title']: 'revoked' if row['revoked'] else row['visibility']
                for row in self.query('SELECT title,visibility,revoked FROM deck_publication')}

    def on(self):
        """(the switch in the database, what public pages read)"""
        [row] = self.query('SELECT enabled FROM riftbound_publishing_setting')
        return row['enabled'], json.loads((self.folder / 'cards.json').read_text())['enabled']

    def run(self, *argv, name='riftbound_public_store'):
        """(exit code, output) of a script. No message may name a Deck, a link, an account or a connection."""
        self.capsys.readouterr()
        code = script(name).main(list(argv))
        out, err = self.capsys.readouterr()
        lines = out.splitlines()
        assert err == '' and lines
        assert name != 'riftbound_public_store' or all(line.startswith('riftbound-public: ') for line in lines), lines
        assert not [value for value in (*self.decks, *map(str, self.decks.values()), *self.titles, OWNER, self.url) if value in out]
        return code, ' '.join(line.removeprefix('riftbound-public: ') for line in lines)

    def publishing(self, *argv):
        return self.run(*argv, name='riftbound_publishing')

    def restore(self, backup):
        """What riftbound-restore does before Riftbound starts: the marker first, then the swap."""
        (self.folder / store.MARKER).write_text(BACKUP + '\n')
        self.use(backup)


def failing(*_):
    raise ProjectionUnavailable()


def script(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / f'scripts/{name}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def new(copy, fresh, tmp_path, monkeypatch, capsys):  # noqa: F811
    """A migrated host with no public folder yet."""
    monkeypatch.delenv('PUBLIC_PROJECTION_DIR', raising=False)
    monkeypatch.setenv('DATABASE_URL', 'postgresql://unused.invalid/pokemon')
    return Site(copy(fresh[0]), tmp_path / 'riftbound-public', monkeypatch, capsys)


@pytest.fixture
def site(new):
    """A host after the install steps."""
    assert new.run('rebuild') == (0, 'both files are written; published Decks: 0')
    return new


def test_a_new_host_is_ready_after_one_rebuild_and_publishing_starts_off(new):
    code, out = new.run('start')  # the first deploy comes before the rebuild
    assert code == 0 and 'current.json is missing; publishing is off' in out and 'riftbound_public_store.py rebuild' in out
    assert not (new.folder / 'current.json').exists() and new.on() == (False, False)
    with pytest.raises(HTTPException) as answer:
        new.publish('Early')
    assert (answer.value.status_code, answer.value.detail['code']) == (503, 'PUBLICATION_UNAVAILABLE')
    assert new.run('rebuild')[0] == 0 and new.run('start') == (0, 'the public files are ready')
    new.publish('First')
    assert new.file() == {'First': 'unlisted'}
    assert new.publishing('on') == (0, 'on') and new.on() == (True, True) and new.publishing() == (0, 'on')
    assert new.publishing('off') == (0, 'off') and new.on() == (False, False) and new.publishing() == (0, 'off')


def test_the_command_runs_as_the_host_runs_it(new):
    def run(*argv, **env):
        return subprocess.run([sys.executable, str(ROOT / 'scripts/riftbound_public_store.py'), *argv], cwd=ROOT,
                              env={**os.environ, **env}, capture_output=True, text=True)
    assert run('rebuild').returncode == 0 and run('start').returncode == 0
    assert run('finish-take-downs').stdout == 'riftbound-public: every saved command has reached the public file\n'
    assert run('rebuild', '--after-restore').returncode == 1
    assert run().returncode == run('unknown').returncode == run('start', '--after-restore').returncode == 2
    stopped = run('start', RIFTBOUND_DATABASE_URL='postgresql://user:hidden@127.0.0.1:1/none')
    assert stopped.returncode == 1 and '(OperationalError)' in stopped.stdout and 'hidden' not in stopped.stdout + stopped.stderr
    assert 'is not set' in run('start', RIFTBOUND_DATABASE_URL='').stdout


@pytest.mark.parametrize('loss', ['folder', 'file', 'damaged', 'cut short'])
def test_rebuild_restores_every_active_publication_and_no_revoked_one(site, loss):
    listed, unlisted, gone, again = [site.publish(title) for title in ('Listed', 'Unlisted', 'Gone', 'Again')]
    site.show(listed)
    site.publish('Again 2', 'republish', site.decks[again])
    site.revoke(gone)
    before = FilePublicProjection(site.folder).read_state()
    # Commands that never reached the file are as good as the rest.
    site.undelivered(lambda: site.publish('Waiting'), lambda: site.revoke(unlisted))
    current = site.folder / 'current.json'
    if loss == 'folder':
        for path in site.folder.iterdir():
            path.unlink()
        site.folder.rmdir()
    elif loss == 'file':
        current.unlink()
    else:
        current.write_bytes(b'{"format": 2}' if loss == 'damaged' else current.read_bytes()[:-20])
    assert site.run('rebuild') == (0, 'both files are written; published Decks: 3')
    records, revision = FilePublicProjection(site.folder).read_state()
    assert site.file() == {'Listed': 'listed', 'Again 2': 'unlisted', 'Waiting': 'unlisted'}
    assert all(records[token] == record for token, record in before[0].items() if token != unlisted)
    assert revision > before[1] and site.waiting() == 0 and (site.folder / 'cards.json').exists()
    # Every later command still works on the rebuilt file.
    site.show(listed, 'unlisted')
    assert site.file()['Listed'] == 'unlisted'


def test_a_rebuild_never_repeats_a_revision(site):
    first = FilePublicProjection(site.folder).read_state()[1]
    assert abs(first - time.time() * 1000) < 600_000
    FilePublicProjection(site.folder).replace({}, 10 ** 15)
    assert site.run('rebuild')[0] == 0 and FilePublicProjection(site.folder).read_state()[1] == 10 ** 15 + 2


def test_a_command_that_runs_during_a_rebuild_is_not_lost(site, monkeypatch):
    first, second = site.publish('First'), site.publish('Second')
    read, go, install = threading.Event(), threading.Event(), rebuild._install

    def held(*args):
        read.set()
        assert go.wait(30)
        install(*args)
    monkeypatch.setattr(rebuild, '_install', held)
    with ThreadPoolExecutor(3) as pool, psycopg.connect(site.url, autocommit=True) as watch:
        try:
            running = pool.submit(rebuild.rebuild)
            assert read.wait(30)  # it has read the database and written nothing yet
            commands = [pool.submit(site.revoke, first), pool.submit(site.show, second)]
            deadline = time.monotonic() + 30
            while watch.execute("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=914705 AND NOT granted"
                                ' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())').fetchone()[0] < 2:
                assert time.monotonic() < deadline and not any(command.done() for command in commands)
                time.sleep(0.01)
        finally:
            go.set()
        for done in (running, *commands):
            done.result(30)
    assert site.file() == {'Second': 'listed'} and site.publications() == {'First': 'revoked', 'Second': 'listed'}


def test_a_publication_without_a_stored_snapshot_stops_the_rebuild(site):
    token = site.publish('First')
    before = site.bytes()
    site.query('DELETE FROM publication_command WHERE token=%s', token)
    code, out = site.run('rebuild')
    assert code == 1 and 'no stored snapshot; nothing was changed' in out and site.bytes() == before


@pytest.fixture
def restored(site, copy):
    """The restore of the ticket: a backup, then five Decks' later history, then that backup in place of the database."""
    titles = ('Revoked later', 'Made Unlisted later', 'Republished later', 'Untouched')
    revoked, hidden, again, _ = tokens = [site.publish(title) for title in titles]
    for token in tokens:
        site.show(token)
    assert site.publishing('on')[0] == 0
    backup = copy(site.url)
    site.revoke(revoked)
    site.show(hidden, 'unlisted')
    site.publish('New title', 'republish', site.decks[again])
    site.publish('Published later')
    # The backup's outbox still waits, as after a crash. None of it may replay.
    with psycopg.connect(backup) as conn:
        conn.execute('UPDATE publication_command SET projected=false')
    site.revoked, site.again, site.live = revoked, again, site.url
    site.restore(backup)
    assert site.publications() == dict.fromkeys(titles, 'listed')
    return site


AFTER = {'Made Unlisted later': 'unlisted', 'New title': 'listed', 'Untouched': 'listed'}


def corrected(site):
    """What must hold after the restore's steps, however many times they were run."""
    assert site.file() == AFTER and site.on() == (False, False) and site.waiting() == 0
    assert site.publications() == {**AFTER, 'Revoked later': 'revoked'}
    assert not (site.folder / store.MARKER).exists() and 'Published later' not in (site.folder / 'current.json').read_text()
    return True


def test_a_restore_brings_back_nothing_a_collector_took_down(restored):
    before = FilePublicProjection(restored.folder).read_state()
    code, out = restored.run('rebuild', '--after-restore')
    assert (code, out) == (0, 'published Decks: 1 revoked, 2 updated, 1 removed, 1 kept; publishing is off')
    assert corrected(restored)
    records, revision = FilePublicProjection(restored.folder).read_state()
    assert records == {token: before[0][token] for token in records} and revision > before[1]
    # A later plain rebuild changes none of it, even from the database alone.
    (restored.folder / 'current.json').unlink()
    assert restored.run('rebuild')[0] == 0 and corrected(restored)
    assert FilePublicProjection(restored.folder).read() == records
    # Nor does the next command, which drains the outbox first, and the versions go on from the public ones.
    assert restored.publishing('on')[0] == 0
    restored.publish('Newer title', 'republish', restored.decks[restored.again])
    assert restored.file() == {'Made Unlisted later': 'unlisted', 'Newer title': 'listed', 'Untouched': 'listed'}
    assert restored.query('SELECT version FROM deck_publication WHERE token=%s', restored.again) == [{'version': 3}]


class Killed(BaseException):
    """The process stops here: no handler runs."""


STEPS = [('set_publishing', 'before'), ('_stored_records', 'before'), ('cards', 'before'), ('cards', 'after'),
         ('_install', 'before'), ('_install', 'after')]


@pytest.mark.parametrize('step,when', STEPS, ids=[f'{when} {step}' for step, when in STEPS])
@pytest.mark.parametrize('lost', [False, True], ids=['file kept', 'file lost'])
def test_a_restore_stopped_at_any_step_keeps_riftbound_down_until_a_rerun_finishes_it(restored, monkeypatch, step, when, lost):
    if lost:
        (restored.folder / 'current.json').unlink()
    target, name = (cards, 'write') if step == 'cards' else (rebuild, step)
    real = getattr(target, name)

    def killed(*args):
        if when == 'after':
            real(*args)
        raise Killed()
    with monkeypatch.context() as patch:
        patch.setattr(target, name, killed)
        with pytest.raises(Killed):
            restored.run('rebuild', '--after-restore')
    assert (restored.folder / store.MARKER).exists()
    code, out = restored.run('start')
    assert code == 1 and 'restore is waiting' in out
    assert restored.publishing('on')[0] == 1
    code, out = restored.run('rebuild', '--after-restore')
    assert code == 0 and 'publishing is off' in out
    if lost:  # the first run may have written a file by now, and it still says that the real one was lost
        assert 'the public file was lost' in out and 'backup of 2026-12-26 03:00:00 UTC' in out
        assert restored.on() == (False, False) and not (restored.folder / store.MARKER).exists()
        assert restored.file() == dict.fromkeys(('Revoked later', 'Made Unlisted later', 'Republished later', 'Untouched'), 'listed')
    else:
        assert 'lost' not in out and corrected(restored)
    assert restored.run('start') == (0, 'the public files are ready')


def test_a_restore_with_the_public_file_lost_says_what_nobody_knows(restored):
    (restored.folder / 'current.json').unlink()
    (restored.folder / store.MARKER).write_text('nightly copy.dump\n')
    code, out = restored.run('rebuild', '--after-restore')
    assert code == 0 and restored.on() == (False, False) and restored.waiting() == 0
    assert out.startswith('published Decks: 0 revoked, 0 updated, 0 removed, 4 kept; publishing is off ')
    assert ('nothing records what changed after the backup named "nightly copy.dump": a link revoked since then may be back. '
            'Publishing stays off until the owner decides') in out


def test_a_restore_without_any_published_deck_warns_about_no_link(site):
    (site.folder / 'current.json').unlink()
    (site.folder / store.MARKER).write_text('20261226T030000Z-riftbound-manual.dump\n')
    code, out = site.run('rebuild', '--after-restore')
    assert code == 0 and 'no link is back' in out and 'may be back' not in out
    assert site.on() == (False, False) and site.file() == {} and not (site.folder / store.MARKER).exists()


BAD_FILES = {'cut short': lambda text: text[:-9], 'not a record': lambda text: json.dumps(
                 {**json.loads(text), 'decks': dict.fromkeys(json.loads(text)['decks'], {'visibility': 'listed'})}),
             'an unknown visibility': lambda text: text.replace('"listed"', '"hidden"'),
             "another game's": lambda text: text.replace('"riftbound"', '"pokemon"')}


@pytest.mark.parametrize('case', BAD_FILES)
def test_a_damaged_or_foreign_file_stops_the_restore_steps_with_nothing_changed(restored, case):
    current = restored.folder / 'current.json'
    current.write_text(BAD_FILES[case](current.read_text()))
    files, rows = restored.bytes(), data(restored.url)
    code, out = restored.run('rebuild', '--after-restore')
    assert code == 1 and 'current.json' in out
    assert restored.bytes() == files and data(restored.url) == rows
    current.unlink()  # as the runbook says: moved away, it is lost
    code, out = restored.run('rebuild', '--after-restore')
    assert code == 0 and 'the public file was lost' in out


@pytest.mark.parametrize('marker', ['file', 'symlink'])
def test_nothing_runs_or_turns_on_while_a_restore_waits(restored, marker):
    if marker == 'symlink':
        (restored.folder / store.MARKER).unlink()
        (restored.folder / store.MARKER).symlink_to('nowhere')
    files, rows = {name: value for name, value in restored.bytes().items()} if marker == 'file' else None, data(restored.url)
    for refused in (restored.run('rebuild'), restored.run('start'), restored.publishing('on')):
        assert refused[0] == 1 and 'a database restore is waiting for its steps' in refused[1]
    with pytest.raises(ProjectionUnavailable):
        store.open_store()
    with pytest.raises(HTTPException) as answer:
        restored.publish('Too early')
    assert answer.value.status_code == 503
    code, out = restored.run('finish-take-downs')  # this outbox is the backup's
    assert code == 0 and 'left alone' in out
    restored.query("DELETE FROM location WHERE name='private Too early'")
    assert data(restored.url) == rows and (files is None or restored.bytes() == files)
    # The restored switch says on. A card load must not bring public pages back with it.
    cards.write()
    assert restored.on() == (True, False)


def test_after_restore_needs_a_waiting_restore(site):
    site.publish('First')
    files, rows = site.bytes(), data(site.url)
    code, out = site.run('rebuild', '--after-restore')
    assert code == 1 and 'no database restore is waiting' in out and site.bytes() == files and data(site.url) == rows


def test_a_restore_first_finishes_the_take_downs_the_live_database_saved(site, copy):
    first, second, third = [site.publish(title) for title in ('First', 'Second', 'Third')]
    for token in (first, second, third):
        site.show(token)
    backup = copy(site.url)
    site.undelivered(lambda: site.revoke(first), lambda: site.show(second, 'unlisted'))
    assert site.file() == dict.fromkeys(('First', 'Second', 'Third'), 'listed')
    # A public folder that can't be written stops the restore before anything is swapped.
    site.folder.chmod(0o500)
    try:
        code, out = site.run('finish-take-downs')
    finally:
        site.folder.chmod(0o700)
    assert code == 1 and 'failed' in out and site.waiting() == 2
    assert site.run('finish-take-downs')[0] == 0
    assert site.file() == {'Second': 'unlisted', 'Third': 'listed'} and site.waiting() == 0
    site.restore(backup)
    assert site.run('rebuild', '--after-restore')[0] == 0
    assert site.publications() == {'First': 'revoked', 'Second': 'unlisted', 'Third': 'listed'}
    assert site.file() == {'Second': 'unlisted', 'Third': 'listed'}


def test_a_lost_file_has_no_take_downs_left_and_a_damaged_one_stops_them(site):
    token = site.publish('First')
    site.undelivered(lambda: site.revoke(token))
    current = site.folder / 'current.json'
    current.write_text('{')
    code, out = site.run('finish-take-downs')
    assert code == 1 and "current.json can't be read" in out and current.read_text() == '{'
    current.unlink()
    code, out = site.run('finish-take-downs')
    assert code == 0 and 'current.json is lost' in out and not current.exists() and site.waiting() == 1


def test_another_games_folder_is_refused_and_left_as_it_is(site):
    current = site.folder / 'current.json'
    site.publish('First')
    # A Pokémon snapshot names no game.
    FilePublicProjection(site.folder).apply('P' * 32, {'visibility': 'listed', 'snapshot': {'title': 'Other', 'version': 1}})
    (site.folder / 'cards.json').unlink()
    before = site.bytes()
    for refused in (site.run('rebuild'), site.run('finish-take-downs'), site.publishing('on')):
        assert refused[0] == 1 and "another game's Decks" in refused[1]
    assert site.bytes() == before and current.exists()


def test_a_lost_file_with_publishing_on_stops_the_start_until_a_rebuild(site):
    site.publish('First')
    assert site.publishing('on')[0] == 0
    current = site.folder / 'current.json'
    for lose in (current.unlink, lambda: current.write_text('{')):
        lose()
        left = current.exists()
        code, out = site.run('start')
        assert code == 1 and 'publishing is on, so Riftbound must not start; run riftbound_public_store.py rebuild' in out
        assert current.exists() == left
        assert site.run('rebuild')[0] == 0 and site.run('start')[0] == 0
        assert site.file() == {'First': 'unlisted'} and site.on() == (True, True)


def test_every_start_writes_the_settings_an_earlier_release_changed_in_the_database_only(site):
    assert json.loads((site.folder / 'cards.json').read_text())['pictures'] is True
    site.query('UPDATE riftbound_picture_setting SET enabled=false')
    assert site.run('start')[0] == 0
    assert json.loads((site.folder / 'cards.json').read_text())['pictures'] is False
    site.folder.chmod(0o500)
    try:
        code, out = site.run('start')
    finally:
        site.folder.chmod(0o700)
    assert code == 1 and 'the public folder could not be read or written' in out


def test_publishing_turns_on_only_with_a_readable_public_file(site):
    current = site.folder / 'current.json'
    for lose in (current.unlink, lambda: current.write_text('{')):
        lose()
        code, out = site.publishing('on')
        assert code == 1 and 'riftbound_public_store.py rebuild first. Nothing was changed' in out and site.on() == (False, False)
    assert site.run('rebuild')[0] == 0 and site.publishing('on') == (0, 'on')


def test_a_switch_whose_write_fails_says_that_public_pages_are_still_on(site, monkeypatch):
    assert site.publishing('on')[0] == 0
    with monkeypatch.context() as patch:
        patch.setattr(cards, 'replace_file', failing)
        code, out = site.publishing('off')
        assert code == 1 and 'STILL ON' in out and 'turn Riftbound off on the host' in out and site.on() == (False, True)
        code, out = site.publishing()
        assert code == 0 and out.startswith('off ') and 'still says on' in out
    assert site.publishing('off') == (0, 'off') and site.on() == (False, False)
    (site.folder / 'cards.json').unlink()
    code, out = site.publishing()
    assert code == 0 and 'missing' in out
    assert site.publishing('off') == (0, 'off')
    site.query('DELETE FROM riftbound_publishing_setting')  # no row means off
    assert site.publishing() == (0, 'off')
    site.monkeypatch.setenv('RIFTBOUND_DATABASE_URL', 'postgresql://user:hidden@127.0.0.1:1/none')
    code, out = site.publishing('off')
    assert code == 1 and 'STILL ON' in out and 'hidden' not in out


@pytest.mark.parametrize('value', [None, '', '  ', 'relative/public'], ids=['unset', 'empty', 'blank', 'relative'])
def test_without_a_usable_folder_nothing_is_published_and_pokemons_is_never_used(site, monkeypatch, tmp_path, value):
    pokemon = FilePublicProjection(tmp_path / 'pokemon')
    with pokemon.writer(initialize=True):
        pass
    before = {path.name: path.read_bytes() for path in pokemon.directory.iterdir()}
    monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(pokemon.directory))
    monkeypatch.chdir(tmp_path)
    site.query('UPDATE riftbound_publishing_setting SET enabled=true')
    if value is None:
        monkeypatch.delenv('RIFTBOUND_PUBLIC_DIR')
    else:
        monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', value)
    with pytest.raises(HTTPException) as answer:
        site.publish('First')
    assert answer.value.status_code == 503 and site.publications() == {}
    for command in (['rebuild'], ['rebuild', '--after-restore'], ['finish-take-downs'], ['start']):
        code, out = site.run(*command)
        assert code == 1 and 'RIFTBOUND_PUBLIC_DIR is not set to an absolute path' in out
    assert site.publishing('on')[0] == 1
    assert site.publishing()[1].startswith('on')
    code, out = site.publishing('off')
    assert code == 1 and ('no public file could be written' in out if not value else 'STILL ON' in out)
    assert site.query('SELECT enabled FROM riftbound_publishing_setting') == [{'enabled': False}]
    assert {path.name: path.read_bytes() for path in pokemon.directory.iterdir()} == before
    assert sorted(path.name for path in tmp_path.iterdir()) == ['pokemon', 'riftbound-public']


def test_neither_file_names_the_collector_or_the_private_deck(site):
    token = site.publish('Public title')
    text = ''.join(value.decode() for value in site.bytes().values())
    assert 'Public title' in text and token in text
    assert not [value for value in (OWNER, 'private Public title', str(site.decks[token])) if value in text]
