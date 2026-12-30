"""What anyone may read of a Published Riftbound Deck (#1086): the Deck, its Standard result today, its cost and its pictures.

These routes take no session and never open the database: they read the two files of the public folder and the rules in the
code. Every one of them first checks the publishing switch, because a publish accepted just before publishing was turned off
can still reach the public file. Each answer names its fields in a model here, and a stored field it doesn't name is dropped.
"""
import re
import time
from dataclasses import dataclass
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import ValidationError

from app.core.inventory.bounded_work import Late
from app.core.prices.cost import CostStatus, IncompleteReason, summarize
from app.core.prices.price_budget import HARD_SECONDS
from app.core.publications.active_snapshot import (PROJECTION_LANE, UNREADABLE, SnapshotLate, SnapshotReader, error,
                                                   export_deadline, public_path, raise_for, snapshot_digest)
from app.core.publications.public_projection import ProjectionUnavailable
from app.core.publications.publish import PUBLIC_HEADERS, TOKEN, PublicModel
from app.games.riftbound.formats.deck_format_checks import DISCLAIMER, check_date
from app.games.riftbound.formats.format_evaluator import DeckLine, evaluate_format
from app.games.riftbound.formats.format_rules import format_rules

from .models import PublicCard, PublicSnapshot, StoredSnapshot
from .public_cards import PublicCards, read_cards
from .store import open_store

CARD_FILE_SECONDS = 3.0
QUANTITY = re.compile(r'[1-9][0-9]{0,17}')
# Browsers keep a redirect this long after pictures or publishing are turned off.
PICTURE_CACHE = 'public, max-age=300'


def todays_cards(request: Request) -> PublicCards:
    """The public card file, while publishing is on. Off reads as if the Deck had never been published."""
    request.state.asked = time.monotonic()
    try:
        cards = PROJECTION_LANE.run(read_cards, CARD_FILE_SECONDS)
    except (Late, ProjectionUnavailable):
        raise error(503, 'PUBLIC_PROJECTION_UNAVAILABLE') from None
    if not cards.enabled:
        raise error(404, 'PUBLISHED_DECK_NOT_FOUND')
    return cards


# The switch is checked for the whole router, so no public route can be added without it.
router = APIRouter(prefix='/api/public', tags=['published deck'], dependencies=[Depends(todays_cards)])


@dataclass(frozen=True)
class ActiveDeck:
    token: str
    version: int
    digest: str
    snapshot: StoredSnapshot
    quantities: tuple[int, ...]  # by card, in the Deck List's order


def _parse(token: str, record) -> ActiveDeck:
    try:
        snapshot = StoredSnapshot.model_validate(record['snapshot'])
        if not all(QUANTITY.fullmatch(card.quantity) for card in snapshot.cards):
            raise ValueError('quantity')
    except (KeyError, TypeError, ValueError, ValidationError):
        raise ProjectionUnavailable() from None
    return ActiveDeck(token, snapshot.version, snapshot_digest(record['snapshot']), snapshot,
                      tuple(int(card.quantity) for card in snapshot.cards))


_reader = SnapshotReader(record=lambda token, timeout: open_store().read_record(token, timeout=timeout), parse=_parse)


class PublishedCard(PublicCard):
    image_url: str | None
    large_image_url: str | None


class PublishedDeck(PublicSnapshot):
    cards: list[PublishedCard]


class PublishedFormatIssue(PublicModel):
    code: str
    reason: str
    kind: Literal['deck', 'card']
    effect: Literal['not_legal', 'unknown']
    lines: list[str]  # the edition_ref of each card it concerns


class PublishedFormatCheck(PublicModel):
    version: int
    digest: str
    format: Literal['standard']
    status: Literal['legal', 'not_legal', 'unknown']
    issues: list[PublishedFormatIssue]
    notes: list[str]
    evaluated_on: date
    disclaimer: str


class PublishedCardPrice(PublicModel):
    edition_ref: str
    status: Literal['quote', 'unavailable']
    amount: str | None
    display_amount: str | None


class PublishedDeckCost(PublicModel):
    version: int
    digest: str | None  # null when the Deck couldn't be read in time; then there are no figures either
    status: CostStatus
    reason: IncompleteReason | None = None
    amount: str | None = None
    display_amount: str | None = None
    currency: Literal['USD'] = 'USD'
    total_copies: str | None = None
    priced_copies: str | None = None
    editions: list[PublishedCardPrice] = []


def _answer(model: PublicModel) -> JSONResponse:
    return JSONResponse(model.model_dump(mode='json'), headers=PUBLIC_HEADERS)


def _picture_url(cards: PublicCards, printing_ref: str, size: str) -> str | None:
    if cards.picture(printing_ref, size) is None:
        return None
    return f'/api/riftbound/public/art/{printing_ref}/{size}'


@router.get('/decks/{token}', response_model=PublishedDeck)
def published_deck(token: str, cards: PublicCards = Depends(todays_cards)):
    if not TOKEN.fullmatch(token):
        raise error(404, 'PUBLISHED_DECK_NOT_FOUND')
    snapshot = _reader.read_current_for_export(token, deadline=export_deadline()).snapshot
    shown = [PublishedCard(**{**card.model_dump(), **{fact: cards.corrected(card.printing_ref, fact, getattr(card, fact))
                                                      for fact in ('card_types', 'domains')}},
                           image_url=_picture_url(cards, card.printing_ref, 'small'),
                           large_image_url=_picture_url(cards, card.printing_ref, 'large')) for card in snapshot.cards]
    return _answer(PublishedDeck(**{**snapshot.model_dump(), 'cards': shown}))


@router.get('/decks/{token}/versions/{version}/format-checks', response_model=PublishedFormatCheck)
def published_format_check(request: Request, token: str, version: str, cards: PublicCards = Depends(todays_cards)):
    """Whether the Published Deck is legal in Standard today in UTC, by the private check's own rules on today's cards."""
    deadline = export_deadline()
    active = _reader.read_for_export(token, public_path(request, token, version), deadline=deadline)
    lines = []
    for card, quantity in zip(active.snapshot.cards, active.quantities):
        printing = cards.printings.get(card.printing_ref)
        known = printing is not None and not printing.held and printing.card in cards.facts
        lines.append(DeckLine(card.edition_ref, quantity, printing.card if printing else card.printing_ref, held=not known))
    result = evaluate_format(lines, cards.facts, format_rules('standard'), check_date(None))
    _reader.revalidate_for_export(active, deadline=deadline)
    return _answer(PublishedFormatCheck(
        version=active.version, digest=active.digest, format='standard', status=result.status,
        issues=[PublishedFormatIssue(code=issue.code, reason=issue.reason, kind=issue.kind, effect=issue.effect,
                                     lines=list(issue.lines)) for issue in result.issues],
        notes=list(result.notes), evaluated_on=result.evaluated_on, disclaimer=DISCLAIMER))


@router.get('/decks/{token}/versions/{version}/cost', response_model=PublishedDeckCost)
def published_cost(request: Request, token: str, version: str, cards: PublicCards = Depends(todays_cards)):
    """The Published Deck's cost at today's prices. The three seconds are this route's own, the card file's read included: the
    gateway signs its limit with a key Riftbound never holds."""
    deadline, number = request.state.asked + HARD_SECONDS, public_path(request, token, version)
    try:
        active = _reader.read_active(token, number, deadline=deadline)
        quantities = {}
        for card, quantity in zip(active.snapshot.cards, active.quantities):
            quantities[card.edition_ref] = quantities.get(card.edition_ref, 0) + quantity
        prices = {ref: cards.price(ref) for ref in quantities}
        _reader.revalidate(active, deadline=deadline)
    except SnapshotLate:
        return _answer(PublishedDeckCost(version=number, digest=None, status='incomplete', reason='deadline'))
    except UNREADABLE as exc:
        raise_for(exc)
    figures = summarize(quantities, prices)
    return _answer(PublishedDeckCost(
        version=active.version, digest=active.digest,
        **{name: figures.get(name) for name in ('status', 'reason', 'amount', 'display_amount', 'total_copies', 'priced_copies')},
        editions=[PublishedCardPrice(edition_ref=ref, status=price.status, amount=price.amount,
                                     display_amount=price.display_amount) for ref, price in prices.items()]))


@router.get('/art/{printing_ref}/{size}', response_class=Response, status_code=302,
            responses={302: {'description': 'The linked picture'}, 404: {'description': 'No picture'}})
def published_picture(printing_ref: str, size: str, cards: PublicCards = Depends(todays_cards)):
    """The Printing's picture, linked at TCGplayer as in ``art.py`` and never fetched or stored."""
    address = cards.picture(printing_ref, size)
    if address is None:
        raise error(404, 'ART_NOT_FOUND')
    return RedirectResponse(address, status_code=302, headers={'Cache-Control': PICTURE_CACHE})
