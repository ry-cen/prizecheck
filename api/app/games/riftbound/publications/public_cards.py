"""The public card file as public pages read it (#1086). ``cards.py`` writes it.

The owner's reviewed corrections aren't in the file, so they are applied here. Nothing here opens the database.
"""
import json
import os
import threading
from collections.abc import Mapping
from dataclasses import dataclass

from app.core.prices import quotes
from app.core.prices.quote_contract import parse_amount
from app.core.prices.quotes import QuoteView
from app.core.publications.public_projection import ProjectionUnavailable
from app.games.riftbound.art import picture_address
from app.games.riftbound.formats.format_evaluator import CardFacts, PrintingNumber
from app.games.riftbound.formats.reviewed_facts import reviewed_facts

from .cards import FILE
from .store import public_dir


@dataclass(frozen=True)
class Printing:
    card: str               # the Card Identity's key
    held: bool              # held for review now
    product_id: str | None


@dataclass(frozen=True)
class PublicCards:
    """Today's cards by public reference. A reference that isn't here is a card nothing is known about."""
    enabled: bool                       # the publishing switch
    pictures: bool                      # the picture switch
    facts: Mapping[str, CardFacts]      # the active Catalog by Card Identity key, with the owner's corrections
    printings: Mapping[str, Printing]
    prices: Mapping[str, QuoteView]     # by Edition

    def corrected(self, printing_ref: str, fact: str, stored: list[str]) -> list[str]:
        """What a published card says for ``fact``: the owner's correction if there is one, else what was stored."""
        printing = self.printings.get(printing_ref)
        review = reviewed_facts().get(printing.card) if printing else None
        return sorted(review.facts[fact]) if review and fact in review.facts else stored

    def picture(self, printing_ref: str, size: str) -> str | None:
        """TCGplayer's address of the Printing's picture, or None when there is none or pictures are off."""
        printing = self.printings.get(printing_ref)
        return picture_address(printing.product_id, size) if self.pictures and printing else None

    def price(self, edition_ref: str) -> QuoteView:
        return self.prices.get(edition_ref) or quotes.unavailable('not_found')


def _names(values):
    return None if values is None else frozenset(values)


def _facts(key, card) -> CardFacts:
    facts = CardFacts(card['name'], _names(card['card_types']), _names(card['domains']), _names(card['tags']), card['unique'],
                      tuple(PrintingNumber(set_id, number) for set_id, number in card['printings']))
    review = reviewed_facts().get(key)
    return review.correct(facts) if review else facts


def _price(amount) -> QuoteView:
    if amount is None:
        return quotes.unavailable('no_price')
    if (value := parse_amount(amount)) is None:
        raise ValueError('amount')
    return QuoteView(status='quote', amount=amount, display_amount=quotes.format_usd(value))


def _parse(data: bytes) -> PublicCards:
    document = json.loads(data)
    if document['format'] != 1:
        raise ValueError('format')
    return PublicCards(
        enabled=document['enabled'] is True, pictures=document['pictures'] is True,
        facts={key: _facts(key, card) for key, card in document['cards'].items()},
        printings={ref: Printing(row['card'], row['held'], row['product_id']) for ref, row in document['printings'].items()},
        prices={ref: _price(row['amount']) for ref, row in document['editions'].items()})


_lock = threading.Lock()
_held = None  # (open file, its stat, PublicCards). The open file keeps its inode from being reused by a newer one.


def read_cards() -> PublicCards:
    """The file as it is now, parsed once for each time it is replaced. ProjectionUnavailable when it can't be read."""
    global _held
    path = public_dir() / FILE
    try:
        now, held = os.stat(path), _held  # in this order: the file is still held open after the look at the path
        if held and os.path.samestat(held[1], now):
            return held[2]
        with _lock:
            held = _held
            if held and os.path.samestat(held[1], os.stat(path)):
                return held[2]
            stream = path.open('rb')
            try:
                _held = found = (stream, os.fstat(stream.fileno()), _parse(stream.read()))
            except BaseException:
                stream.close()
                raise
            if held:
                held[0].close()
            return found[2]
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise ProjectionUnavailable() from error
