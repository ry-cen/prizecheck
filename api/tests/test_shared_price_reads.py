"""The game-free price reads and cost answers (``app.core.prices.quotes``, ``app.core.decks.deck_cost``), with a game made up
here: its rows and prices reach them only through what it passes in. No database."""
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import threading
import time
from uuid import UUID, uuid4

import psycopg
import pytest

from app.core.decks.deck_cost import deck_copies, deck_cost, uncaptured_deck_cost
from app.core.decks.deck_list_capture import CapturedLine, DeckListCapture
from app.core.inventory.bounded_work import Lane
from app.core.prices import quotes
from app.core.prices.price_budget import Budget

UPDATED = datetime(2026, 12, 1, tzinfo=timezone.utc)


def budget(seconds=3.0):
    return Budget(hard=time.monotonic() + seconds, caller="user:u")


def view(row, at):
    return quotes.unavailable("not_found") if row is None else quotes.quote(row["price"], UPDATED, None, at)


def priced(prices, ids, lane=None):
    return quotes.edition_quotes(ids, budget(), read=lambda asked, timeout: {i: {"price": prices[i]} for i in asked if i in prices},
                                 view=view, lane=lane or Lane("made-up", 1))


def test_a_quote_comes_only_from_the_rows_the_caller_reads(monkeypatch):
    monkeypatch.setattr(quotes, "now", lambda: UPDATED + timedelta(hours=49))
    metal, foil, missing = uuid4(), uuid4(), uuid4()
    views = priced({metal: Decimal("1234.500000"), foil: None}, [metal, foil, missing, metal])
    assert list(views) == [metal, foil, missing]
    assert (views[metal].amount, views[metal].display_amount, views[metal].stale) == ("1234.5", "$1,234.50", True)
    assert [(views[i].status, views[i].reason) for i in (foil, missing)] == [("unavailable", "no_price"), ("unavailable", "not_found")]


def test_rows_are_read_in_one_bounded_snapshot_of_the_connection_passed_in():
    edition, seen = uuid4(), []

    class Connection:
        isolation_level = None

        def __enter__(self):
            return self

        def __exit__(self, *_):
            seen.append("closed")

        def transaction(self):
            seen.append(self.isolation_level)
            return nullcontext()

        def execute(self, query, params=None):
            seen.append((query, params))
            return [{"id": edition}]

    assert quotes.read_rows(lambda **options: seen.append(options) or Connection(), "MADE UP", [edition], 250) == {edition: {"id": edition}}
    assert seen == [{"connect_timeout": 2}, psycopg.IsolationLevel.REPEATABLE_READ, ("SET LOCAL statement_timeout = 250", None),
                    ("SET LOCAL lock_timeout = 250", None), ("MADE UP", ([edition],)), "closed"]


def test_one_games_stalled_reads_leave_anothers_alone():
    stalled, release, edition = Lane("stalled", 1), threading.Event(), uuid4()
    try:
        assert quotes.stored_quotes([edition], 0.05, read=lambda *_: release.wait(5), view=view, lane=stalled) is None
        late = quotes.edition_quotes([edition], budget(0.6), read=lambda *_: {}, view=view, lane=stalled)
        assert late[edition].reason == "deadline"
        assert priced({edition: Decimal(1)}, [edition], Lane("other", 1))[edition].amount == "1"
    finally:
        release.set()


@pytest.mark.parametrize("seconds,error,reason", [
    (3.0, psycopg.OperationalError("down"), "inventory_unavailable"), (3.0, OSError("down"), "inventory_unavailable"),
    (0.0, AssertionError("an exhausted budget captured"), "deadline")])
def test_a_capture_that_cannot_be_read_says_why(seconds, error, reason):
    def capture(timeout_ms):
        raise error
    with pytest.raises(quotes.Uncaptured) as caught:
        quotes.capture_within(budget(seconds), Lane("made-up", 1), capture)
    assert caught.value.reason == reason


def test_what_a_capture_refuses_passes_through():
    def capture(timeout_ms):
        raise LookupError("no such Deck")
    with pytest.raises(LookupError):
        quotes.capture_within(budget(), Lane("made-up", 1), capture)


def test_the_shared_deck_cost_has_three_figures_and_no_cheaper_versions():
    held, listed = UUID(int=1), UUID(int=2)
    captured = DeckListCapture(holdings={held: 1}, lines=(CapturedLine(held, 1, 0), CapturedLine(listed, 3, 2)),
                               owner_revision=4, deck_list_revision=5, catalog_revision=6,
                               want_list_counting="all_at_once", settings_revision=7)
    copies = deck_copies(captured)
    answer = deck_cost(uuid4(), captured, copies, priced({held: Decimal("0.5"), listed: Decimal("0.25")}, copies.listed))
    assert (answer.amount, answer.deck_list_cost.amount, answer.cost_to_complete.amount) == ("0.5", "1.25", "0.5")
    assert answer.cost_to_complete.total_copies == "2"
    assert not [name for name in answer.model_dump() if "cheap" in name]
    assert uncaptured_deck_cost(uuid4(), "deadline").cost_to_complete.reason == "deadline"
