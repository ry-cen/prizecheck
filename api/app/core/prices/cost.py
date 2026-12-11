"""The cost fold shared by every price route: Estimated Deck Cost and Pricing Coverage figures over opaque keys.

``summarize`` folds ``{key: positive int quantity}`` and ``{key: QuoteView}`` into the status, counts, exact amount and
display amount that the private Deck route, the Want List route, the Trade value route and the Published Deck route all
return, so their figures and labels match. The route modules (Pokemon) own the price reads and call it.

Arithmetic is exact: quantities are Python integers (base-10 strings on the wire) and quote amounts are integer
micro-dollars, so neither a bigint quantity nor a long sum can lose a digit. The only rounding is the final display.

``cheaper_versions`` folds the same views into what switching the still-needed copies to the cheapest priced playable
Edition would save (#794), with the same coverage rules: an unpriced Edition is never $0 and never chosen.

Contract: docs/prices.md ("Deck cost").
"""
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

from app.core.decks.printing import choose_edition
from app.core.prices.quote_contract import parse_amount
from app.core.inventory.settings import WantListCounting

CostStatus = Literal['priced', 'empty', 'no_quotes', 'incomplete']
IncompleteReason = Literal['deadline', 'store_unavailable', 'validation_unavailable', 'inventory_unavailable']
_INCOMPLETE = ('deadline', 'store_unavailable', 'validation_unavailable')
_MICRO = 10**6


class DeckCostFigures(BaseModel):
    """One cost figure over a set of copies, with the same statuses, counts and labels as the top-level fields."""
    status: CostStatus
    reason: IncompleteReason | None = None
    total_copies: str | None = None
    priced_copies: str | None = None
    stale_copies: str | None = None
    unknown_age_copies: str | None = None
    fallback_copies: str | None = None
    amount: str | None = None
    display_amount: str | None = None
    currency: Literal['USD'] = 'USD'


class CheaperEdition(BaseModel):
    """One side of a cheaper-versions switch: a Card Edition, its display data and its price each."""
    edition_id: UUID
    name: str
    set_name: str
    collector_number: str
    descriptor: dict
    price_each: str           # The display price of one copy ("$0.25", "<$0.01").
    listed: str               # The copies the Deck's Deck List names it for now; "0" when no line names it.


class CheaperLine(BaseModel):
    """One Deck List line's still-needed copies at the cheapest priced playable Edition. The copies the collector owns
    stay on ``named``, so a partly owned line splits into both Editions."""
    named: CheaperEdition
    cheaper: CheaperEdition
    copies: str               # The still-needed copies that switch.
    saving: str               # Exact: copies times the difference in price each.
    display_saving: str


class CheaperSaving(BaseModel):
    """What switching every still-needed copy to the cheapest priced playable Edition saves, with the Pricing Coverage
    of those copies. ``incomplete`` carries no figures: a price or catalog row could not be read in time."""
    status: Literal['priced', 'incomplete']
    reason: IncompleteReason | None = None
    total_copies: str | None = None     # The still-needed copies.
    priced_copies: str | None = None    # Those whose named Edition has a price; fewer than total marks the saving partial.
    amount: str | None = None           # Exact saving; "0" when no line has a cheaper version.
    display_amount: str | None = None


class CheaperVersions(CheaperSaving):
    lines: list[CheaperLine] = []


class CheapestVersion(BaseModel):
    """A Deck List line's cheapest priced playable Edition, which may be its own."""
    edition_id: UUID
    cheapest_edition_id: UUID


class DeckCost(BaseModel):
    deck_id: UUID
    status: CostStatus
    reason: IncompleteReason | None = None
    owner_revision: int | None = None        # The inventory revision the cost belongs to; None when nothing was captured.
    total_copies: str | None = None          # Every copy in the Deck (base-10 integer); None only when the capture failed.
    priced_copies: str | None = None         # The coverage numerator; None unless every row was evaluated.
    stale_copies: str | None = None          # Priced copies whose provider quote is over 48 hours old.
    unknown_age_copies: str | None = None    # Priced copies whose provider quote time is unknown.
    fallback_copies: str | None = None       # Always "0" now that no read refreshes (ADR 0019); kept for the clients.
    amount: str | None = None                # Exact decimal subtotal of the priced copies.
    display_amount: str | None = None        # The only rounded form.
    currency: Literal['USD'] = 'USD'
    # Deck Lists 08. The fields above stay the cost of the Deck's Holdings for today's client; the planned UI overhaul
    # moves to these and retires them.
    deck_list_revision: int | None = None    # The Deck List revision the figures belong to; None when nothing was captured.
    deck_list_cost: DeckCostFigures          # Every Deck List line at its full quantity.
    cost_to_complete: DeckCostFigures        # Only the copies still needed; ``empty`` ($0.00) when nothing needs buying.
    # Decklist import #208: the Want List counting setting ``cost_to_complete`` follows and the settings revision it was
    # read at (the setting moves neither revision above); None when nothing was captured.
    want_list_counting: WantListCounting | None = None
    settings_revision: int | None = None
    # #794, only when asked for (``cheaper``): what the cheapest playable versions save on ``cost_to_complete``'s copies,
    # and the cheapest version of each line with a copy still needed.
    cheaper_versions: CheaperVersions | None = None
    cheapest_versions: list[CheapestVersion] = []


def _micros(amount: str) -> int:
    """An amount already validated by ``quote_contract.parse_amount`` (``^(0|[1-9]\\d{0,11})(\\.\\d{1,6})?$``)."""
    whole, _, fraction = amount.partition('.')
    return int(whole) * _MICRO + int(fraction.ljust(6, '0'))


def _exact(micros: int) -> str:
    whole, fraction = divmod(micros, _MICRO)
    return f'{whole}.{fraction:06d}'.rstrip('0').rstrip('.')


def _display(micros: int) -> str:
    """Half-up to cents, once; a positive sub-cent subtotal is '<$0.01' (the same rule as ``prices.format_usd``)."""
    if 0 < micros < _MICRO // 100:
        return '<$0.01'
    cents = (micros + _MICRO // 200) // (_MICRO // 100)
    return f'${cents // 100:,}.{cents % 100:02d}'


def summarize(quantities: dict, views: dict) -> dict:
    """Estimated Deck Cost and Pricing Coverage fields for ``{key: positive int quantity}`` and ``{key: QuoteView}``.

    Shared by the private Deck route (ticket 09) and the Published Deck route (ticket 12); keys are opaque (Edition ids or
    public references). An empty mapping is the empty Deck. Coverage is numeric only when no row failed with deadline,
    store_unavailable or validation_unavailable."""
    if not quantities:
        return {'status': 'empty', 'total_copies': '0', 'priced_copies': '0', 'stale_copies': '0',
                'unknown_age_copies': '0', 'fallback_copies': '0', 'amount': '0', 'display_amount': _display(0)}
    total = sum(quantities.values())
    base = {'total_copies': str(total)}
    failed = [view.reason for view in views.values() if view.status == 'failed' and view.reason in _INCOMPLETE]
    if failed:
        return {'status': 'incomplete', 'reason': 'deadline' if 'deadline' in failed else failed[0], **base}
    priced = stale = unknown = micros = 0
    for key, quantity in quantities.items():
        view = views[key]
        if view.status != 'quote':
            continue
        priced += quantity
        micros += _micros(view.amount) * quantity
        if view.age == 'unknown':
            unknown += quantity
        elif view.stale:
            stale += quantity
    counts = {'priced_copies': str(priced), 'stale_copies': str(stale), 'unknown_age_copies': str(unknown),
              'fallback_copies': '0'}
    if priced == 0:
        return {'status': 'no_quotes', **base, **counts}
    return {'status': 'priced', 'amount': _exact(micros), 'display_amount': _display(micros), **base, **counts}


@dataclass(frozen=True)
class Playable:
    """The playable versions of some Card Editions, read for one price access. ``versions`` maps each to itself first,
    then the versions the game module found playable (for Pokémon, the active Editions of its Printing and its Reprint
    Group whose Format Standing is no worse), in catalog order; ``display`` has every one of them. ``failed`` says why
    they could not be read, and then nothing else is set."""
    versions: dict[UUID, tuple[UUID, ...]] = field(default_factory=dict)
    display: dict[UUID, dict] = field(default_factory=dict)
    failed: IncompleteReason | None = None


def cheapest_version(versions: tuple[UUID, ...], views: dict) -> UUID | None:
    """The cheapest priced Edition of ``versions``, the earliest winning a tie, so the named Edition keeps one; None
    when none has a price."""
    edition, chosen_by = choose_edition(list(versions), views, parse_amount=parse_amount)
    return edition if chosen_by == 'cheapest_price' else None


def cheaper_versions(needs: dict, views: dict, playable: Playable, listed: dict | None = None) -> CheaperVersions:
    """The saving and the switches for ``{Edition id: still-needed copies}``, priced by ``views`` (which hold every
    playable version). A line switches only when its named Edition has a price and a playable version costs less; its
    saving is exact. Coverage is ``summarize``'s over the needed copies. ``listed`` is the Deck List's copies by
    Edition, for the totals a switch writes."""
    covered = summarize(needs, {key: views[key] for key in needs})
    if playable.failed or covered['status'] == 'incomplete':
        return CheaperVersions(status='incomplete', reason=playable.failed or covered['reason'])
    listed = listed or {}

    def side(edition: UUID) -> CheaperEdition:
        shown = playable.display[edition]
        return CheaperEdition(edition_id=edition, name=shown['name'], set_name=shown['set_name'],
                              collector_number=shown['collector_number'], descriptor=shown['descriptor'],
                              price_each=views[edition].display_amount, listed=str(listed.get(edition, 0)))

    lines, saved = [], 0
    for edition, copies in needs.items():
        cheaper = cheapest_version(playable.versions.get(edition, (edition,)), views)
        if cheaper in (None, edition) or views[edition].status != 'quote':
            continue
        saving = (_micros(views[edition].amount) - _micros(views[cheaper].amount)) * copies
        saved += saving
        lines.append(CheaperLine(named=side(edition), cheaper=side(cheaper), copies=str(copies),
                                 saving=_exact(saving), display_saving=_display(saving)))
    return CheaperVersions(status='priced', total_copies=covered['total_copies'], priced_copies=covered['priced_copies'],
                           amount=_exact(saved), display_amount=_display(saved), lines=lines)
