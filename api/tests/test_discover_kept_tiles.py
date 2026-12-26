"""Discover keeps the tiles it worked out, and none of them outlives what it was worked out from (docs/public-projections.md,
"Discover lists legal decks"). The world is ``test_discover_listing``'s: a real manifest and record store, with PostgreSQL
forbidden while Discover answers.
"""
from datetime import date
import time

import pytest

from app.core.art import public as public_art
from app.core.publications import public_records
from app.core.publications.public_records import price_key
from app.games.pokemon.formats import format_evaluator, published_format_checks
from app.games.pokemon.publications import discovery
from test_discover_listing import LEGAL, OVER, ROTATING, USER, catalog, discover, list_publicly, listed, priced, published, tokens
from test_discover_listing import store, today  # noqa: F401  (autouse)
from test_publications import command, edition_refs
from test_published_cost import generation, quarantine, write_price
from test_card_attributes import edition_of


@pytest.fixture
def worked(monkeypatch):
    """The tokens Discover worked out, in order: each one is a tile it had not kept."""
    discovery._tiles.clear()
    found, real = [], discovery._work_out
    monkeypatch.setattr(discovery, "_work_out",
                        lambda chunk, *args: found.extend(token for token, _ in chunk) or real(chunk, *args))
    return found


def test_a_tile_is_worked_out_once_and_answers_the_same_as_when_it_was_new(store, worked):
    catalog()
    priced(store, "me01-001", "0.25")
    (_, legal), (_, over) = published(LEGAL), published(OVER)
    first = discover().json()
    assert [deck["url"] for deck in first["decks"]] == [f"/published/{legal}"] and first["decks"][0]["cost"]["amount"] == "0.25"
    # A Deck that isn't legal is remembered too, so it isn't judged on every request.
    assert sorted(worked) == sorted([legal, over])
    assert discover().json() == first and discover("?format=standard").json()["decks"] == first["decks"]
    assert len(worked) == 2


def test_a_hidden_or_withdrawn_deck_is_gone_from_the_next_answer_while_its_tile_is_kept(store, worked):
    catalog()
    (hidden_deck, hidden), (withdrawn_deck, withdrawn) = published(LEGAL), published(LEGAL)
    assert set(tokens()) == {hidden, withdrawn}
    before = generation(store)
    assert list_publicly(USER, hidden_deck, "unlisted").status_code == 200
    assert tokens() == [withdrawn]
    assert command(USER, withdrawn_deck, "DELETE").status_code == 200
    assert tokens() == []
    # Neither change wrote a public record, so both tiles would still be used if the list allowed them.
    assert generation(store) == before and len(discovery._tiles) == 2
    assert list_publicly(USER, hidden_deck).status_code == 200
    assert tokens() == [hidden] and len(worked) == 2


def test_a_republished_deck_shows_its_new_content(store):
    catalog()
    deck, token = published(LEGAL, title="Before")
    assert [found["title"] for found in listed()] == ["Before"]
    assert command(USER, deck, "PUT", title="After").status_code == 200
    assert [(found["title"], found["url"]) for found in listed()] == [("After", f"/published/{token}")]


def test_a_price_or_a_quarantine_changes_the_next_answer(store):
    catalog()
    published(LEGAL)
    assert listed()[0]["cost"]["amount"] is None
    priced(store, "me01-125", "1.50")
    assert listed()[0]["cost"] == {"amount": "6", "priced_copies": "4", "total_copies": "60"}
    quarantine(store, edition_refs(edition_of("me01-125"))[0])
    assert listed()[0]["cost"] == {"amount": None, "priced_copies": "0", "total_copies": "60"}


def test_a_rule_that_bans_a_card_removes_the_deck_with_no_record_written(store, monkeypatch):
    catalog()
    _, token = published(LEGAL)
    assert tokens() == [token]
    before, real = generation(store), format_evaluator.format_rules
    source = (format_evaluator.RULES_DIR / "standard.toml").read_text()
    banned = format_evaluator.load_rules(source.replace("bans = []", 'bans = [\n  { set = "me01", number = "125", '
                                                        'name = "Rare Candy", banned_from = 2026-10-01 },\n]').encode())
    with monkeypatch.context() as patch:
        patch.setattr(format_evaluator, "format_rules", lambda name: banned if name == "standard" else real(name))
        assert tokens() == []
    assert tokens() == [token] and generation(store) == before


def test_a_rule_date_that_passes_removes_the_deck_with_no_record_written(store, monkeypatch, worked):
    catalog()
    _, token = published(ROTATING)
    before = generation(store)
    # Regulation mark G rotates out of Standard on 2026-04-10. The day before that is in the same window.
    for day, shown, count in ((date(2026, 4, 8), [token], 1), (date(2026, 4, 9), [token], 1), (date(2026, 4, 10), [], 2)):
        monkeypatch.setattr(discovery, "today", lambda day=day: day)
        assert tokens() == shown and len(worked) == count, day
    assert generation(store) == before


def test_kept_tiles_are_not_used_when_the_records_cannot_be_read(store, monkeypatch):
    catalog()
    _, token = published(LEGAL)
    assert tokens() == [token]

    def unreadable(*args, **kwargs):
        raise public_records.ProjectionUnavailable()
    with monkeypatch.context() as patch:
        patch.setattr(public_records.FilePublicRecords, "read_records", unreadable)
        answer = discover()
        assert answer.status_code == 503 and answer.json()["detail"]["code"] == "PUBLIC_CATALOG_UNAVAILABLE"
    assert tokens() == [token]


def test_a_tile_is_kept_only_when_every_read_behind_it_worked(store, monkeypatch, worked):
    catalog()
    _, token = published(LEGAL)

    def unreadable(*args, **kwargs):
        raise public_records.ProjectionUnavailable()
    with monkeypatch.context() as patch:
        patch.setattr(published_format_checks, "read_facts", unreadable)
        assert discover().status_code == 503
    with monkeypatch.context() as patch:
        patch.setattr(discovery, "selections", unreadable)  # the art choices alone: the Deck still shows, as before
        assert tokens() == [token]
    assert not discovery._tiles
    assert tokens() == [token] == tokens() and len(worked) == 3


def test_everything_behind_a_tile_is_read_at_the_generation_it_is_kept_under(store, monkeypatch):
    catalog()
    published(LEGAL)
    current, read = generation(store), []
    for owner, name in ((discovery, "marketplace_states"), (discovery, "selections"), (published_format_checks, "read_facts")):
        monkeypatch.setattr(owner, name, lambda *args, real=getattr(owner, name), name=name, generation=None, **kwargs: (
            read.append((name, generation)) or real(*args, generation=generation, **kwargs)))
    discovery._tiles.clear()
    listed()
    assert sorted(read) == [(name, current) for name in ("marketplace_states", "read_facts", "selections")]
    assert [key[3] for key in discovery._tiles] == [current]


@pytest.mark.parametrize("reader", ["marketplace_states", "selections"])
def test_a_change_that_lands_while_a_page_is_worked_out_is_in_the_next_answer(store, monkeypatch, reader):
    catalog()
    published(LEGAL)
    priced(store, "me01-125", "1.50")
    ref = edition_refs(edition_of("me01-125"))[0]
    price = store.read_records([price_key(ref)], deadline=time.monotonic() + 5).records[price_key(ref)].value
    real, landed = getattr(discovery, reader), []

    def overtaken(*args, **kwargs):
        if not landed:
            landed.append(True)
            write_price(store, ref, {**price, "amount": "2.00"})
        return real(*args, **kwargs)
    monkeypatch.setattr(discovery, reader, overtaken)
    # All of a page's records are read as they were when it began, so this one has the old price and isn't kept as the new one.
    assert listed()[0]["cost"]["amount"] == "6" and landed
    assert listed()[0]["cost"]["amount"] == "8"


def test_a_picture_is_read_on_every_request_because_art_storage_moves_no_record(store, monkeypatch, worked):
    catalog()
    _, token = published(LEGAL)
    ref = edition_refs(edition_of("me01-001"))[1]
    source = listed()[0]["image_url"]
    before = generation(store)
    pointers = {(ref, "small"): {"key": "tcgdex/fixture", "sha256": "a" * 64, "content_type": "image/webp"}}
    monkeypatch.setattr(public_art, "read_pointer", lambda ref, size: pointers.get((ref, size)))
    assert listed()[0]["image_url"] == f"/api/public/art/{ref}/small?v=aaaaaaaa"
    pointers.clear()
    assert listed()[0]["image_url"] == source
    assert generation(store) == before and worked == [token]


def test_a_reviewed_art_choice_is_kept_with_its_tile(store, monkeypatch, worked):
    catalog()
    published(LEGAL)
    assert listed()[0]["featured_name"] == "Bulbasaur"
    discovery._tiles.clear()
    [(_, active)], _ = discovery.listed_snapshots(parse=discovery.public_deck.parse_record)
    [row] = [row for row in active.rows if row.name == "Bulbasaur"]
    withheld = {"mode": "withheld", "printing_ref": row.printing_ref, "descriptor": row.variant, "set_id": row.set_id,
                "collector_number": row.collector_number}
    monkeypatch.setattr(discovery, "selections", lambda refs, **kwargs: {row.edition_ref: withheld})
    shown = listed()
    assert shown[0]["featured_name"] not in (None, "Bulbasaur")
    assert listed() == shown and len(worked) == 2


def test_a_changed_source_setting_is_not_answered_from_a_kept_tile(store, monkeypatch, worked):
    catalog()
    priced(store, "me01-125", "1.50")
    published(LEGAL)
    assert listed()[0]["cost"]["amount"] == "6"
    monkeypatch.setenv("PRICE_READS", "off")
    assert listed()[0]["cost"]["amount"] is None
    monkeypatch.setenv("PRICE_READS", "on")
    kept = len(worked)
    monkeypatch.setattr(discovery, "excluded_prefixes", lambda: ("tcgdex",))
    assert listed()[0]["cost"]["amount"] == "6" and len(worked) == kept + 1


def test_the_kept_tiles_have_a_fixed_limit(store, monkeypatch, worked):
    catalog()
    monkeypatch.setattr(discovery, "KEPT_TILES", 2)
    decks = [published(LEGAL)[1] for _ in range(3)]
    assert tokens() == decks[::-1]
    assert len(discovery._tiles) == 2
    # Dropping a tile never drops its Deck from the answer.
    assert tokens() == decks[::-1] and len(discovery._tiles) == 2
