"""FilePublicProjection.read_record and derived: one parse per installed manifest, fresh records, and every replacement
seen (#77)."""
import codecs
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

import pytest
from fastapi import HTTPException

from app.main import app  # noqa: F401
from app.core.publications import public_projection
from app.core.publications.public_projection import ProjectionUnavailable
from app.games.pokemon.publications import discovery
from app.games.pokemon.publications.store import public_projection_store

A, B = 'A' * 32, 'B' * 32


def record(value):
    return {'visibility': 'unlisted', 'snapshot': {'n': value}}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(tmp_path))
    with public_projection_store().writer(initialize=True):
        pass
    parses = []
    real = public_projection._record_texts

    def counting(decks):
        parses.append(1)
        return real(decks)
    monkeypatch.setattr(public_projection, '_record_texts', counting)
    return public_projection_store(), parses


def swap(projection, change, compact=True):
    """An out-of-band atomic replacement that keeps the revision."""
    value = json.loads(projection.path.read_text())
    change(value['decks'])
    pending = projection.path.with_name('.pending-test')
    pending.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':') if compact else None))
    os.replace(pending, projection.path)


def test_the_manifest_is_parsed_once_until_the_writer_replaces_it(store):
    projection, parses = store
    projection.apply(A, record(1))
    projection.apply(B, record(2))
    assert [projection.read_record(t)['snapshot']['n'] for t in (A, B, A)] == [1, 2, 1]
    assert len(parses) == 1
    projection.apply(A, None)
    assert projection.read_record(A) is None and projection.read_record(B) == record(2)
    assert len(parses) == 2


def test_a_publish_reads_the_manifest_once_and_writes_the_same_bytes_as_before(store, monkeypatch):
    projection, _ = store
    odd = {'visibility': 'listed', 'snapshot': {'title': 'Pokémon "é" \u2028 \\ 😀\n', 'n': [1, 2.5, 1e30, None, True], 'empty': {}}}
    projection.apply(A, odd)
    reads = []
    real = json.load
    monkeypatch.setattr(public_projection.json, 'load', lambda stream: reads.append(1) or real(stream))
    with projection.writer() as writer:
        writer.apply(B, record(2))
    assert len(reads) == 1
    expected = projection.path.with_name('expected')
    with expected.open('w', encoding='utf-8') as stream:
        json.dump({'format': 1, 'revision': 2, 'decks': {A: odd, B: record(2)}}, stream, ensure_ascii=False, separators=(',', ':'))
    assert projection.path.read_bytes() == expected.read_bytes()


def test_a_second_write_and_a_replacement_under_the_writer_are_both_kept(store):
    projection, _ = store
    with projection.writer() as writer:
        writer.apply(A, record(1))
        writer.apply(B, record(2))
    assert projection.read_state() == ({A: record(1), B: record(2)}, 2)
    with projection.writer() as writer:
        swap(projection, lambda decks: decks.update({A: record(3)}))
        writer.apply(B, None)
    assert projection.read_state() == ({A: record(3)}, 3)


def test_a_write_that_fails_is_not_carried_into_the_next_one(store, monkeypatch):
    projection, _ = store
    projection.apply(A, record(1))
    before = projection.path.read_bytes()
    with projection.writer() as writer:
        with monkeypatch.context() as patch:
            patch.setattr(public_projection.os, 'replace', lambda *_: (_ for _ in ()).throw(OSError()))
            with pytest.raises(ProjectionUnavailable):
                writer.apply(A, record(2))
        assert projection.path.read_bytes() == before
        writer.apply(B, record(3))
    assert projection.read_state() == ({A: record(1), B: record(3)}, 2)


def test_each_read_is_a_fresh_object(store):
    projection, _ = store
    projection.apply(A, record(1))
    projection.read_record(A)['snapshot']['n'] = 99
    assert projection.read_record(A) == record(1)


def test_an_atomic_rewrite_with_the_same_revision_is_seen(store):
    projection, _ = store
    projection.apply(A, record(1))
    assert projection.read_record(A) == record(1)
    swap(projection, lambda decks: decks.update({A: record(2)}))
    assert projection.read_record(A) == record(2)


def test_same_size_same_revision_replacements_are_each_seen(store):
    projection, _ = store
    projection.apply(A, record('0000'))
    for i in range(1, 51):
        projection.read_record(A)
        swap(projection, lambda decks: decks.update({A: record(f'{i:04d}')}))
        assert projection.read_record(A)['snapshot']['n'] == f'{i:04d}'


def test_an_in_place_rewrite_that_changes_the_size_is_seen(store):
    projection, _ = store
    projection.apply(A, record(1))
    projection.read_record(A)
    value = json.loads(projection.path.read_text())
    value['decks'][A] = record('a longer value')
    Path(projection.path).write_text(json.dumps(value, separators=(',', ':')))
    assert projection.read_record(A) == record('a longer value')


def test_a_broken_manifest_is_unavailable_even_after_a_cached_read(store):
    projection, _ = store
    projection.apply(A, record(1))
    good = json.loads(projection.path.read_text())
    broken = [b'not json', json.dumps({**good, 'format': 2}).encode(), json.dumps({**good, 'decks': []}).encode(),
              codecs.BOM_UTF8 + json.dumps(good).encode(), json.dumps(good).encode('utf-16'), b'{"format":1,"x":"\xff"}']
    for body in broken:
        assert projection.read_record(A) == record(1)  # fills the cache
        pending = projection.path.with_name('.pending-test')
        pending.write_bytes(body)
        os.replace(pending, projection.path)
        with pytest.raises(ProjectionUnavailable):
            projection.read_record(A)
        pending.write_text(json.dumps(good, separators=(',', ':')))
        os.replace(pending, projection.path)
        assert projection.read_record(A) == record(1)
    projection.path.unlink()
    with pytest.raises(ProjectionUnavailable):
        projection.read_record(A)


def test_concurrent_readers_across_replacements_raise_nothing_and_the_final_read_is_fresh(store):
    projection, _ = store
    projection.apply(A, record(0))
    failures = []

    def read():
        try:
            for _ in range(50):
                projection.read_record(A)
        except BaseException as exc:  # noqa: BLE001
            failures.append(exc)
    threads = [threading.Thread(target=read) for _ in range(8)]
    for thread in threads:
        thread.start()
    for i in range(1, 11):
        projection.apply(A, record(i))
    for thread in threads:
        thread.join(30)
    assert failures == []
    assert projection.read_record(A) == record(10)


def test_two_projection_directories_do_not_share_records(tmp_path, monkeypatch):
    for name, value in (('one', 1), ('two', 2)):
        monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(tmp_path / name))
        with public_projection_store().writer(initialize=True) as writer:
            writer.apply(A, record(value))
    for name, value in (('one', 1), ('two', 2), ('one', 1)):
        monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(tmp_path / name))
        assert public_projection_store().read_record(A) == record(value)


def counted(result=lambda decks, revision: (sorted(decks), revision)):
    calls = []

    def build(decks, revision):
        calls.append(revision)
        return result(decks, revision)
    return build, calls


def test_a_derived_value_is_worked_out_once_until_the_manifest_is_replaced(store):
    projection, _ = store
    projection.apply(A, record(1))
    build, calls = counted()
    first = projection.derived(build)
    assert first == ([A], 1) and projection.derived(build) is first and public_projection_store().derived(build) is first
    projection.apply(B, record(2))
    assert projection.derived(build) == ([A, B], 2) and calls == [1, 2]
    swap(projection, lambda decks: decks.pop(A))  # keeps the revision
    assert projection.derived(build) == ([B], 2) and calls == [1, 2, 2]


def test_each_build_has_its_own_value_and_cannot_change_a_record(store):
    projection, _ = store
    projection.apply(A, record(1))
    names, _ = counted()
    emptied, _ = counted(lambda decks, revision: decks[A]['snapshot'].clear())
    assert projection.derived(emptied) is None and projection.derived(names) == ([A], 1)
    assert projection.read_record(A) == record(1)


def test_a_build_that_fails_is_tried_again(store):
    projection, _ = store

    def failing(decks, revision):
        raise ProjectionUnavailable()
    build, calls = counted(failing)
    for _ in range(2):
        with pytest.raises(ProjectionUnavailable):
            projection.derived(build)
    assert calls == [0, 0]


def test_a_removed_or_broken_manifest_is_unavailable_even_after_a_derived_value(store):
    projection, _ = store
    build, _ = counted()
    projection.derived(build)
    good = projection.path.read_bytes()
    projection.path.write_bytes(good + b'x')
    with pytest.raises(ProjectionUnavailable):
        projection.derived(build)
    projection.path.unlink()
    with pytest.raises(ProjectionUnavailable):
        projection.derived(build)


def test_listed_snapshots_are_parsed_once_and_a_malformed_record_is_503_every_time(store):
    projection, _ = store
    parsed = []

    def parse(token, value):
        parsed.append(token)
        return value['snapshot']['n']
    projection.apply(A, {**record(1), 'visibility': 'listed'})
    projection.apply(B, record(2))
    for _ in range(3):
        assert discovery.listed_snapshots(parse=parse) == (((A, 1),), 2)
    assert parsed == [A]
    swap(projection, lambda decks: decks[B].update(visibility='secret'))
    for _ in range(2):
        with pytest.raises(HTTPException) as refused:
            discovery.listed_snapshots(parse=parse)
        assert refused.value.status_code == 503


ANOTHER_PROCESS = """
import sys
from app.main import app
from app.games.pokemon.publications import discovery
def parse(token, record):  # one function for every read, so the second read is answered from the kept Decks
    return token
for _ in sys.stdin:
    listed, revision = discovery.listed_snapshots(parse=parse)
    print(revision, *[token[0] for token, _ in listed], flush=True)
"""


@pytest.mark.slow(reason='process: starts three API processes')
def test_every_process_stops_listing_a_deck_on_its_next_read_and_so_does_a_restarted_one(store):
    projection, _ = store

    def start():
        return subprocess.Popen([sys.executable, '-c', ANOTHER_PROCESS], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                text=True, cwd=Path(__file__).parents[1])

    def listed(process):
        process.stdin.write('\n')
        process.stdin.flush()
        return process.stdout.readline().split()
    for token in (A, B):
        projection.apply(token, {**record(1), 'visibility': 'listed'})
    workers = [start(), start()]
    try:
        for _ in range(2):
            assert [listed(worker) for worker in workers] == [['2', 'A', 'B']] * 2
        projection.apply(A, None)  # revoked
        assert [listed(worker) for worker in workers] == [['3', 'B']] * 2
        projection.apply(B, record(1))  # unlisted
        workers.append(start())
        assert [listed(worker) for worker in workers] == [['4']] * 3
    finally:
        for worker in workers:
            worker.kill()
            worker.communicate()
