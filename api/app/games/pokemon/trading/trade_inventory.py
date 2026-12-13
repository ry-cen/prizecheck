"""Trade inventory steps: opening, replacing an offer, picking and confirming a swap.

Only the proposer reserves copies on a proposed round. Replacing an accepted
round releases both owners before checking caps and reserving the changer's
copies. Both owners are locked before replacement; a refused replacement rolls
back the close, picks, revisions and log together.
"""
import re
from collections.abc import Iterable, Mapping
from typing import Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.decks.deck_deletion import unsorted_leaf
from app.core.decks.store import write_deck_list
from app.games.pokemon.decks.commands import advance_deck_list
from app.core.inventory.location_paths import location_paths
from app.core.inventory.location_tree import error, refuse
from app.db import connect
from app.identity import verified_user
from app.core.inventory.inventory_core import add_in, is_deck, leaf, quantity, take_out
from app.core.social.threads import count_message, member_thread, normalize_text, touch_threads, write_event
from app.core.social.discovery import count_new_contact, new_contact_lock
from app.core.social.discovery import reach_one, require_not_suspended, trader_user
from app.core.catalog.card_facts import card_facts
from app.core.social.friend_copies import friend_trade_copies
from app.core.social.owners import NOW, advance_revision, begin_owner_command, count_owner_command, lock_owners, replay_owner_receipt
from app.core.social.trades import (TRADES, ReplayedTradeSend, replay_initial_trade_send, TradeStep, TradeView, allowed, close_trade, other_side, record_trade_update, role_of,
                            run_trade_step, side_gives, store_trade, write_trade, trade_slot, offer_diff)
from app.core.trading.trade_list import own_trade_copies
from app.core.trading.trade_picks import (insert_trade_picks, make_trade_picks, replacement_trade_picks, stale_pick_trades,
                          trade_pick_shortfalls)
from app.core.trading.trade_wants import lower_trade_wants
from app.core.decks.edition_needs import edition_needs
from app.core.trading.deck_switches import DeckSwitch, deck_switch_candidates

router = APIRouter(prefix='/api/trades', tags=['trades'])

# Card Editions one side of a Trade may list.
MAX_TRADE_LINES = 50
# Copies one Trade line may name.
MAX_TRADE_COPIES = 9999
# Deck switches one Confirm swap may choose (Trading #279).
MAX_DECK_SWITCHES = 50


class TradeLineRequest(BaseModel):
    edition_id: UUID
    quantity: str           # "1" to "9999"


class TradeCashRequest(BaseModel):
    cents: str                       # whole US cents "1".."99999999", else 422 INVALID_CASH
    payer: Literal['you', 'them']    # relative to the collector sending this proposal


class SendTradeProposal(BaseModel):
    """A Trade Proposal. Exactly one of ``recipient_id`` (a Friend's user id, as before) and ``recipient_trader_id``
    (any collector in reach) names the recipient; neither or both is 422 RECIPIENT_REQUIRED."""
    recipient_id: str | None = Field(default=None, min_length=1, max_length=200)
    recipient_trader_id: UUID | None = None
    you_give: list[TradeLineRequest] = []
    you_get: list[TradeLineRequest] = []
    cash: TradeCashRequest | None = None
    idempotency_key: UUID
    message: str | None = None


class DeckSwitchRequest(BaseModel):
    deck_id: UUID
    from_edition_id: UUID
    to_edition_id: UUID
    count: str              # "1".."9999"


class ConfirmSwap(TradeStep):
    """Confirm swap. ``destination_id``: one of the confirmer's own Storage Leaves or Decks for the cards they get, or
    None for Unsorted; ignored when they get none. ``deck_switches``: the switches the collector left ticked, each as
    the side read offered it, with at most its count."""
    destination_id: UUID | None = None
    deck_switches: list[DeckSwitchRequest] = []


class ChangeOffer(TradeStep):
    """A Counter (Trading #278): the countered proposal's revision and a key, then the reply's own lines and cash,
    from the counterer's side, as a send names them."""
    you_give: list[TradeLineRequest] = []
    you_get: list[TradeLineRequest] = []
    cash: TradeCashRequest | None = None


class TradePickPlace(BaseModel):
    """Where the reader takes copies of one Card Edition they give from: one of their own Locations (``name``), or
    Unsorted when the Location was deleted (``location_id`` None), as the Loan Pick List names it. ``short``: copies
    that Location no longer holds for this pick (the pick is out of date when above "0")."""
    edition_id: UUID
    location_id: UUID | None
    name: str
    # The Location's full path, such as "Shelf / Binder 2" (names are unique only among siblings); "Unsorted" too
    # when the Location was deleted.
    path: str
    copies: str
    short: str


class SwitchCard(BaseModel):
    edition_id: UUID
    name: str
    set_code: str
    set_name: str
    collector_number: str
    descriptor: dict
    image_url: str | None


class DeckSwitchOffer(BaseModel):
    deck_id: UUID
    deck_name: str
    from_edition_id: UUID
    to_edition_id: UUID
    count: str
    from_card: SwitchCard
    to_card: SwitchCard


class OwnTradeSide(BaseModel):
    """The reader's own side of a Trade. ``picks``: their Trade Pick List while their copies are promised (empty when
    they give nothing, once they confirmed the swap, and once the Trade closed). ``suggested``: the Pick List **Use
    suggested picks** makes, when a pick is out of date, else empty. ``deck_switches``: the Deck switches Confirm swap
    offers for the cards they get (Trading #279); non-empty only while the Trade is accepted, they haven't confirmed
    the swap and they get cards."""
    trade_id: UUID
    picks: list[TradePickPlace]
    suggested: list[TradePickPlace]
    deck_switches: list[DeckSwitchOffer]


class SwitchedLine(BaseModel):
    edition_id: UUID
    quantity: str


class SwitchedDeck(BaseModel):
    """A Deck one Confirm swap switched: the Deck List revision the switch produced, and the totals the Deck List
    changes batch sets to undo it (``STALE_DECK_LIST`` once the list moves)."""
    deck_id: UUID
    revision: int
    undo: list[SwitchedLine]


class ConfirmedSwap(TradeView):
    """The confirmer's own answer to Confirm swap: the Trade as they read it, plus the Decks their chosen switches
    changed. Only ever answered to the confirmer under ``/api/trades``; ``TradeView`` itself never names a Deck."""
    switched_decks: list[SwitchedDeck] = []


def trade_quantity(raw: str) -> int:
    """A Trade line's copies: a whole number from 1 to ``MAX_TRADE_COPIES``, else 422 INVALID_QUANTITY."""
    value = quantity(raw)
    if value > MAX_TRADE_COPIES:
        error(422, 'INVALID_QUANTITY')
    return value


CASH_CENTS = re.compile(r'[1-9][0-9]{0,7}')   # 1..99,999,999: migration 141's CHECK and the spec's sanity bound


def trade_cash(cash: TradeCashRequest | None) -> tuple[int, str] | None:
    """(cents, payer 'you'|'them') or None for no cash; 422 INVALID_CASH for any other amount text (Trading #277)."""
    if cash is None:
        return None
    if not cash.cents.isascii() or not CASH_CENTS.fullmatch(cash.cents):
        error(422, 'INVALID_CASH')
    return int(cash.cents), cash.payer


def cash_only_side(give, get, cash: tuple[int, str] | None) -> str | None:
    """The sender-relative side that gives only cash (no cards, and pays), or None. A gift plus cash has none."""
    if cash is None:
        return None
    if cash[1] == 'you' and not give:
        return 'you_give'
    if cash[1] == 'them' and not get:
        return 'you_get'
    return None



def had_cash_only_side(conn, row) -> bool:
    """The prior cash payer gave no cards; a gift plus cash is not cash-only."""
    return row['cash_payer'] is not None and not side_gives(conn, row['id'], row['cash_payer'])


def proposal_shape(you_give, you_get, cash_request):
    """The 422 shape rules a send and a Counter share, in order: INVALID_QUANTITY, DUPLICATE_EDITION (one Edition twice
    on one side), SAME_CARD_BOTH_SIDES, TOO_MANY_LINES, TRADE_HAS_NO_CARDS, INVALID_CASH. Returns ``(give, get, cash)``
    as ``(edition, copies)`` lists and ``trade_cash``'s pair; nothing is read or counted."""
    give = [(line.edition_id, trade_quantity(line.quantity)) for line in you_give]
    get = [(line.edition_id, trade_quantity(line.quantity)) for line in you_get]
    for lines in (give, get):
        if len({edition for edition, _ in lines}) != len(lines):
            error(422, 'DUPLICATE_EDITION')
    if {edition for edition, _ in give} & {edition for edition, _ in get}:
        error(422, 'SAME_CARD_BOTH_SIDES')
    if len(give) > MAX_TRADE_LINES or len(get) > MAX_TRADE_LINES:
        error(422, 'TOO_MANY_LINES')
    if not give and not get:
        error(422, 'TRADE_HAS_NO_CARDS')
    return give, get, trade_cash(cash_request)


def check_trade_caps(conn, user_id: str, other_id: str, give, get) -> None:
    """409 NOT_TRADEABLE (``edition_id``, ``available``, ``side``) for the first line that asks for more copies than are
    on that side's Trade List now: the caller's own lines first ('you_give'), then the other side's ('you_get'), read
    through the reach rule (``among='reach'``). Read on the caller's connection, after whatever the step released."""
    mine = own_trade_copies(conn, user_id, [edition for edition, _ in give])
    for edition, copies in give:
        if copies > mine.get(edition, 0):
            refuse(409, 'NOT_TRADEABLE', edition_id=edition, available=mine.get(edition, 0), side='you_give')
    theirs = {item.edition_id: item.listable for item in friend_trade_copies(
        conn, user_id, [other_id], [edition for edition, _ in get], among='reach')}
    for edition, copies in get:
        if copies > theirs.get(edition, 0):
            refuse(409, 'NOT_TRADEABLE', edition_id=edition, available=theirs.get(edition, 0), side='you_get')


def insert_proposal(conn, proposer_id: str, recipient_id: str, names: dict, give, get, cash,
                    countered_from: UUID | None = None, thread_id: UUID | None = None) -> UUID:
    """Inserts a ``proposed`` Trade with its lines in the given order and, when the proposer gives cards, their picks.
    ``names``: ``collector_profile`` rows by user id. ``countered_from``: the proposal a Counter answers.
    ``thread_id``: the durable Trade thread shared by every replacement round. Returns the
    new id; the caller advances revisions and stores the view."""
    trade_id = uuid4()
    conn.execute("""WITH inserted AS (INSERT INTO trade(id, state, proposer_id, recipient_id, proposer_name, recipient_name,
                          cash_cents, cash_payer, countered_from, thread_id)
        VALUES (%s, 'proposed', %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id,thread_id)
        INSERT INTO thread_round_source(kind,round_id,thread_id) SELECT 'trade',id,thread_id FROM inserted""",
                 (trade_id, proposer_id, recipient_id, names[proposer_id]['display_name'],
                  names[recipient_id]['display_name'], cash[0] if cash else 0,
                  ('proposer' if cash[1] == 'you' else 'recipient') if cash else None, countered_from, thread_id))
    for side, lines in (('proposer', give), ('recipient', get)):
        for position, (edition, copies) in enumerate(lines):
            conn.execute('INSERT INTO trade_line(trade_id, side, edition_id, position, quantity) '
                         'VALUES (%s, %s, %s, %s, %s)', (trade_id, side, edition, position, copies))
    if give:
        make_trade_picks(conn, proposer_id, trade_id, 'proposer', dict(give))
    return trade_id


def trade_send_payload(command: SendTradeProposal) -> dict:
    """Preserve old no-message fingerprints; non-null text stays raw in the digest."""
    payload = {'action': 'trade_send', **command.model_dump(mode='json', exclude={'idempotency_key'})}
    if command.recipient_trader_id is None:
        payload.pop('recipient_trader_id')      # a send by user id keeps the digest it had, so replays survive the deploy
    if command.recipient_id is None:
        payload.pop('recipient_id')
    if command.cash is None:
        payload.pop('cash')     # a cash-free send keeps the digest it had before cash, so replays survive the deploy
    if command.message is None:
        payload.pop('message')
    return payload


@router.post('', response_model=TradeView | ReplayedTradeSend, status_code=201)
def send_trade_proposal(command: SendTradeProposal, user_id: str = Depends(verified_user)):
    """Open a Trade thread with a first offer and optional message.

    Shape and replay precede all reads. Message and contact advisory locks precede
    both owner locks; reach, the stranger quota, cash eligibility and listable caps
    are checked before insertion. Only the proposer's cards are promised.
    """
    if (command.recipient_id is None) == (command.recipient_trader_id is None):
        error(422, 'RECIPIENT_REQUIRED')
    if command.recipient_id == user_id:
        error(409, 'OWN_ACCOUNT')
    give, get, cash = proposal_shape(command.you_give, command.you_get, command.cash)
    message = normalize_text(command.message) if command.message is not None else None
    payload = trade_send_payload(command)
    try:
        with connect() as conn, conn.transaction():
            digest, found, stored = replay_owner_receipt(conn, user_id, command.idempotency_key, payload, 'trade')
            if found:
                return replay_initial_trade_send(user_id, stored)
            count_owner_command(conn, user_id, 'trade_command')
            if message is not None:
                conn.execute("SELECT pg_advisory_xact_lock(hashtext('prizecheck.message:' || %s))", (user_id,))
            require_not_suspended(conn, user_id)
            if command.recipient_trader_id is not None:
                recipient = trader_user(conn, command.recipient_trader_id)
                if recipient is None or recipient == user_id:
                    error(409, 'COLLECTOR_UNAVAILABLE')
            else:
                recipient = command.recipient_id
                early = reach_one(conn, user_id, recipient)
                if early is None or early.how != 'friend':
                    error(409, 'COLLECTOR_UNAVAILABLE')
            # Contact accounting and both owners precede all round and thread writes.
            new_contact_lock(conn, user_id)
            lock_owners(conn, user_id, recipient)
            found = reach_one(conn, user_id, recipient)
            if found is None or (command.recipient_id is not None and found.how != 'friend'):
                error(409, 'COLLECTOR_UNAVAILABLE')
            count_new_contact(conn, user_id, recipient)
            profiles = {row['user_id']: row for row in conn.execute(
                'SELECT user_id, display_name, open_to_cash_offers FROM collector_profile WHERE user_id = ANY(%s)',
                ([user_id, recipient],))}
            cash_side = cash_only_side(give, get, cash)
            if cash_side and not (profiles.get(recipient) or {}).get('open_to_cash_offers'):
                refuse(409, 'CASH_ONLY_NOT_OPEN', side=cash_side)
            check_trade_caps(conn, user_id, recipient, give, get)
            if message is not None:
                count_message(conn, user_id)
            thread_id = uuid4()
            low, high = sorted((user_id, recipient))
            conn.execute("INSERT INTO thread(id,kind,user_low,user_high,created_at,last_activity_at,changed_at) VALUES (%s,'trade',%s,%s,now(),now(),now())", (thread_id, low, high))
            for owner in (low, high):
                conn.execute('INSERT INTO thread_member(thread_id,member_id) VALUES (%s,%s)', (thread_id, owner))
            trade_id = insert_proposal(conn, user_id, recipient, profiles, give, get, cash, thread_id=thread_id)
            opened = conn.execute('SELECT * FROM trade WHERE id=%s', (trade_id,)).fetchone()
            empty = {**opened, 'id': uuid4(), 'cash_cents': 0, 'cash_payer': None}
            write_event(conn, thread_id, 'offered', trade_id, actor=trade_slot(conn, thread_id, user_id),
                        data=offer_diff(conn, empty, opened))
            if message is not None:
                conn.execute('INSERT INTO thread_message(id,thread_id,from_low,client_key,body,created_at) VALUES (%s,%s,%s,%s,%s,clock_timestamp())',
                             (uuid4(), thread_id, user_id == low, command.idempotency_key, message))
            from app.core.social.threads import ThreadTouch
            if give:
                advance_revision(conn, user_id)
            touch_threads(conn, [ThreadTouch(id=thread_id, from_low=(user_id == low) if message else None)])
            return store_trade(conn, user_id, command.idempotency_key, digest, trade_id)
    except psycopg.errors.DeadlockDetected:
        error(503, 'INVENTORY_TEMPORARILY_UNAVAILABLE')


@router.post('/{trade_id}/accept', response_model=TradeView)
def accept_trade(trade_id: UUID, step: TradeStep, user_id: str = Depends(verified_user)):
    """The recipient accepts a Trade Proposal whole, and it becomes a Trade. After ``run_trade_step``'s checks (404
    TRADE_NOT_FOUND, 409 TRADE_CHANGED, 409 STEP_NOT_ALLOWED), under the recipient's own lock: 403 ACCOUNT_SUSPENDED
    (the recipient), 409 COLLECTOR_UNAVAILABLE once the proposer isn't in their reach (a deleted proposer included),
    then 409 NOT_TRADEABLE (``edition_id``, ``available``, ``side`` 'you_give') for the first line they give, in the
    order listed, that asks for more copies than are on their Trade List now. Nothing changes on a refusal. The
    proposer gets an 'accepted' update."""
    def apply(conn, row):
        require_not_suspended(conn, user_id)
        if reach_one(conn, user_id, row['proposer_id']) is None:
            error(409, 'COLLECTOR_UNAVAILABLE')
        give = [(line['edition_id'], int(line['quantity'])) for line in conn.execute(
            "SELECT edition_id, quantity FROM trade_line WHERE trade_id=%s AND side='recipient' ORDER BY position",
            (row['id'],))]
        if give:
            # This Trade's recipient side doesn't reserve until the row turns accepted, so it never counts against
            # itself here.
            mine = own_trade_copies(conn, user_id, [edition for edition, _ in give])
            for edition, copies in give:
                if copies > mine.get(edition, 0):
                    refuse(409, 'NOT_TRADEABLE', edition_id=edition, available=mine.get(edition, 0), side='you_give')
            make_trade_picks(conn, user_id, row['id'], 'recipient', dict(give))
            advance_revision(conn, user_id)
        record_trade_update(conn, row, user_id, 'accepted')
        return {'state': 'accepted', 'accepted_at': NOW}

    # Only the recipient may accept, so only the caller's own owner row is ever locked; a proposer's try locks none.
    return run_trade_step(user_id, trade_id, step, 'accept', apply,
                          lambda role, row: [row['recipient_id']] if role == 'recipient' else [])


@router.post('/{trade_id}/offer', response_model=TradeView)
def change_offer(trade_id: UUID, command: ChangeOffer, user_id: str = Depends(verified_user)):
    give, get, cash = proposal_shape(command.you_give, command.you_get, command.cash)
    payload = {'action': 'trade_offer', 'thread_id': str(trade_id),
               **command.model_dump(mode='json', exclude={'idempotency_key'})}
    try:
        with connect() as conn, conn.transaction():
            digest, stored = begin_owner_command(conn, user_id, command.idempotency_key, payload, 'trade')
            if stored is not None:
                return stored
            thread = member_thread(conn, user_id, trade_id, 'trade')
            other = thread['user_high'] if thread['user_low'] == user_id else thread['user_low']
            if other is None:
                error(409, 'COLLECTOR_UNAVAILABLE')
            lock_owners(conn, user_id, other)
            live = conn.execute("SELECT id FROM trade WHERE thread_id=%s AND state <> 'closed'", (trade_id,)).fetchone()
            if live is None:
                error(409, 'OFFER_CHANGED')
            old = conn.execute('SELECT * FROM trade WHERE id=%s FOR NO KEY UPDATE', (live['id'],)).fetchone()
            if old['state'] == 'closed' or old['id'] != command.offer_id:
                error(409, 'OFFER_CHANGED')
            actions = allowed(user_id, old, side_gives(conn, old['id'], role_of(user_id, old)))
            if not {'change_offer', 'counter'} & set(actions):
                error(409, 'STEP_NOT_ALLOWED')
            if old['revision'] != command.revision:
                error(409, 'TRADE_CHANGED')
            require_not_suspended(conn, user_id)
            if reach_one(conn, user_id, other) is None:
                error(409, 'COLLECTOR_UNAVAILABLE')
            profiles = {row['user_id']: row for row in conn.execute(
                'SELECT user_id,display_name,open_to_cash_offers FROM collector_profile WHERE user_id=ANY(%s)', ([user_id, other],))}
            cash_side = cash_only_side(give, get, cash)
            if (cash_side and not profiles[other]['open_to_cash_offers']
                    and not (old['state'] == 'proposed' and role_of(user_id, old) == 'recipient'
                             and had_cash_only_side(conn, old))):
                refuse(409, 'CASH_ONLY_NOT_OPEN', side=cash_side)
            affected = {old[f'{side}_id'] for side in ('proposer', 'recipient')
                        if (side == 'proposer' or old['state'] == 'accepted') and side_gives(conn, old['id'], side)}
            write_trade(conn, old['id'], close_trade(conn, old, user_id, 'countered'))
            check_trade_caps(conn, user_id, other, give, get)
            new_id = insert_proposal(conn, user_id, other, profiles, give, get, cash,
                                     countered_from=old['id'], thread_id=trade_id)
            if give:
                affected.add(user_id)
            for owner in sorted(affected):
                advance_revision(conn, owner)
            new = conn.execute('SELECT * FROM trade WHERE id=%s', (new_id,)).fetchone()
            kind = 'changed_after_agreement' if old['state'] == 'accepted' else (
                'revised' if old['proposer_id'] == user_id else 'countered')
            write_event(conn, trade_id, kind, new_id, actor=trade_slot(conn, trade_id, user_id), data=offer_diff(conn, old, new))
            touch_threads(conn, [trade_id])
            return store_trade(conn, user_id, command.idempotency_key, digest, new_id)
    except psycopg.errors.DeadlockDetected:
        error(503, 'INVENTORY_TEMPORARILY_UNAVAILABLE')


@router.get('/{trade_id}/side', response_model=OwnTradeSide)
def trade_side(trade_id: UUID, destination_id: UUID | None = None, user_id: str = Depends(verified_user)):
    """The reader's own Trade Pick List with their own Location names, which picks are out of date and what Use
    suggested picks would make. One snapshot, no lock, no write. 404 TRADE_NOT_FOUND for anyone who isn't one of the
    Trade's two sides, as for a Trade that doesn't exist. ``deck_switches`` (Trading #279) are what Confirm swap would
    offer now, only while the Trade is accepted, the reader hasn't confirmed and they get cards; ``destination_id``: the
    Deck the cards would arrive in, offering that Deck only (anything else reads as no Deck destination)."""
    with connect() as conn, conn.transaction():
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
        row = conn.execute(
            'SELECT id, proposer_id, state, proposer_swap_at, recipient_swap_at FROM trade '
            'WHERE thread_id = %s AND (proposer_id = %s OR recipient_id = %s) ORDER BY created_at DESC, id DESC LIMIT 1',
            (trade_id, user_id, user_id)).fetchone()
        if row is None:
            error(404, 'TRADE_NOT_FOUND')
        trade_id = row['id']
        side = 'proposer' if row['proposer_id'] == user_id else 'recipient'
        position = {line['edition_id']: index for index, line in enumerate(conn.execute(
            'SELECT edition_id FROM trade_line WHERE trade_id = %s AND side = %s ORDER BY position', (trade_id, side)))}
        picks, short, _ = trade_pick_shortfalls(conn, user_id, {trade_id})
        mine: dict[tuple[UUID, UUID | None], int] = {}
        shortfall: dict[tuple[UUID, UUID | None], int] = {}
        for pick in picks:
            key = (pick['edition_id'], pick['source_location_id'])
            mine[key] = mine.get(key, 0) + int(pick['quantity'])
            shortfall[key] = shortfall.get(key, 0) + short[pick['id']]
        replaced = replacement_trade_picks(conn, user_id, trade_id) if any(shortfall.values()) else None
        names = {location['id']: location['name'] for location in conn.execute(
            'SELECT id, name FROM location WHERE owner_id = %s', (user_id,))}
        paths = location_paths(conn, user_id)
        other = other_side(side)
        received = [(line['edition_id'], int(line['quantity'])) for line in conn.execute(
            'SELECT edition_id, quantity FROM trade_line WHERE trade_id = %s AND side = %s ORDER BY position',
            (trade_id, other))]
        offers: list[DeckSwitch] = []
        if row['state'] == 'accepted' and row[f'{side}_swap_at'] is None and received:
            deck = destination_id if destination_id is not None and is_deck(conn, user_id, destination_id) else None
            offers = deck_switch_candidates(conn, user_id, received, deck_destination=deck)
        facts = card_facts(conn, [edition for offer in offers
                                  for edition in (offer.from_edition_id, offer.to_edition_id)])

    def places(found: dict, missing: dict) -> list[TradePickPlace]:
        ordered = sorted(found.items(), key=lambda item: (position.get(item[0][0], len(position)), -item[1],
                                                           names.get(item[0][1], 'Unsorted').casefold(),
                                                           str(item[0][1])))
        return [TradePickPlace(edition_id=edition, location_id=location, name=names.get(location, 'Unsorted'),
                               path=paths.get(location, names.get(location, 'Unsorted')), copies=str(copies), short=str(missing.get((edition, location), 0)))
                for (edition, location), copies in ordered]

    def card(edition: UUID) -> SwitchCard:
        found = facts[edition]
        return SwitchCard(edition_id=edition, name=found.name, set_code=found.set_code, set_name=found.set_name,
                          collector_number=found.collector_number, descriptor=found.descriptor,
                          image_url=found.image_url)

    return OwnTradeSide(trade_id=trade_id, picks=places(mine, shortfall),
                        suggested=places(replaced, {}) if replaced else [],
                        deck_switches=[DeckSwitchOffer(deck_id=offer.deck_id, deck_name=names[offer.deck_id],
                                                       from_edition_id=offer.from_edition_id,
                                                       to_edition_id=offer.to_edition_id, count=str(offer.count),
                                                       from_card=card(offer.from_edition_id),
                                                       to_card=card(offer.to_edition_id)) for offer in offers])


@router.post('/{trade_id}/picks/use-suggested', response_model=TradeView)
def use_suggested_trade_picks(trade_id: UUID, step: TradeStep, user_id: str = Depends(verified_user)):
    """The side that gives cards replaces every out-of-date pick of theirs with the suggested one
    (``OwnTradeSide.suggested``), under their own lock; only their picks change and only their revision moves. After
    ``run_trade_step``'s checks (404 TRADE_NOT_FOUND, 409 TRADE_CHANGED, 409 STEP_NOT_ALLOWED for a side that gives
    nothing or no longer reserves), 409 PICKS_UP_TO_DATE when no pick is out of date."""
    def apply(conn, row):
        side = role_of(user_id, row)
        replaced = replacement_trade_picks(conn, user_id, row['id'])
        if replaced is None:
            error(409, 'PICKS_UP_TO_DATE')
        conn.execute('DELETE FROM trade_pick WHERE trade_id = %s AND side = %s', (row['id'], side))
        insert_trade_picks(conn, user_id, row['id'], side, replaced)
        advance_revision(conn, user_id)
        return None

    return run_trade_step(user_id, trade_id, step, 'use_suggested_picks', apply, lambda role, row: [user_id])


def _destination(conn, user_id: str, destination_id: UUID | None) -> UUID:
    """Where the confirmer's received cards go: the Storage Leaf or Deck they chose, else 404 LOCATION_NOT_FOUND; or,
    with none chosen, their root Unsorted, made when missing (409 UNSORTED_UNAVAILABLE when the root named Unsorted
    can't hold cards). Plain selects under the owner lock the step took, never ``location_tree.owner_and_rows``."""
    if destination_id is not None:
        if not leaf(conn, user_id, destination_id):
            error(404, 'LOCATION_NOT_FOUND')
        return destination_id
    rows = {row['id']: row for row in conn.execute(
        'SELECT id, name, kind, parent_id, version FROM location WHERE owner_id = %s', (user_id,))}
    return unsorted_leaf(conn, user_id, rows, None)


def requested_switches(command: ConfirmSwap) -> list[tuple[UUID, UUID, UUID, int]]:
    """The Deck switches a Confirm swap asks for, as ``(deck, from, to, copies)`` in request order. The shape checks, in
    order, before any read: 422 INVALID_QUANTITY, 422 DUPLICATE_EDITION (one Deck, from and to twice), 422
    TOO_MANY_LINES (Trading #279)."""
    items = [(item.deck_id, item.from_edition_id, item.to_edition_id, trade_quantity(item.count))
             for item in command.deck_switches]
    if len({item[:3] for item in items}) != len(items):
        error(422, 'DUPLICATE_EDITION')
    if len(items) > MAX_DECK_SWITCHES:
        error(422, 'TOO_MANY_LINES')
    return items


def _line_totals(conn, user_id: str, switches: Iterable[DeckSwitch]) -> dict[tuple[UUID, UUID], int]:
    """The Deck List line totals ``(deck, edition)`` the switches name, one plain read; a line that isn't listed is
    absent (0)."""
    switches = list(switches)
    if not switches:
        return {}
    wanted = {(s.deck_id, edition) for s in switches for edition in (s.from_edition_id, s.to_edition_id)}
    return {(row['deck_id'], row['edition_id']): int(row['quantity']) for row in conn.execute(
        """SELECT deck_id, edition_id, quantity FROM deck_list_line
        WHERE owner_id = %s AND deck_id = ANY(%s) AND edition_id = ANY(%s)""",
        (user_id, list({deck for deck, _ in wanted}), list({edition for _, edition in wanted})))
        if (row['deck_id'], row['edition_id']) in wanted}


def _chosen_switches(conn, user_id: str, received, destination: UUID | None, requested) -> list[DeckSwitch]:
    """The requested Deck switches, each matched against what is offered now by ``(deck, from, to)`` with at most its
    count, else 409 DECK_SWITCH_CHANGED. Nothing is read when none is requested."""
    if not requested:
        return []
    deck_destination = destination if destination is not None and is_deck(conn, user_id, destination) else None
    offered = {(s.deck_id, s.from_edition_id, s.to_edition_id): s.count for s in deck_switch_candidates(
        conn, user_id, received, deck_destination=deck_destination)}
    for deck, from_edition, to_edition, count in requested:
        key = (deck, from_edition, to_edition)
        if key not in offered or count > offered[key]:
            error(409, 'DECK_SWITCH_CHANGED')
    return [DeckSwitch(*item) for item in requested]


def _switch_decks(conn, user_id: str, chosen: list[DeckSwitch],
                  before: Mapping[tuple[UUID, UUID], int]) -> list[SwitchedDeck]:
    """Applies the chosen Deck switches after the received copies arrived (Trading #279), one Deck List write and one
    revision advance for each Deck they change. The received card's line rises to at least its total before the swap
    plus the copies switched; copies that arrived in this Deck already raised it, so they are not counted twice. The
    undo puts each changed line back to its total just before the switch, after the arrival."""
    current = _line_totals(conn, user_id, chosen)
    switched: list[SwitchedDeck] = []
    for deck in dict.fromkeys(item.deck_id for item in chosen):
        lowered: dict[UUID, int] = {}
        raised: dict[UUID, int] = {}
        for item in chosen:
            if item.deck_id == deck:
                lowered[item.from_edition_id] = lowered.get(item.from_edition_id, 0) + item.count
                raised[item.to_edition_id] = raised.get(item.to_edition_id, 0) + item.count
        targets: dict[UUID, int] = {}
        # In the order the switches were chosen, which orders the new lines among themselves (#880).
        for edition in dict.fromkeys([*lowered, *raised]):
            now = current.get((deck, edition), 0)
            if raised.get(edition):
                now = max(now, before.get((deck, edition), 0) + raised[edition])
            targets[edition] = now - lowered.get(edition, 0)
        if any(target < 0 for target in targets.values()):
            raise RuntimeError('Deck switch below zero')
        changed = {edition: target for edition, target in targets.items() if target != current.get((deck, edition), 0)}
        if not changed:
            continue
        write_deck_list(conn, user_id, deck, changed)
        result = advance_deck_list(conn, user_id, deck)
        switched.append(SwitchedDeck(deck_id=deck, revision=result['deck_list'].revision, undo=[
            SwitchedLine(edition_id=edition, quantity=str(current.get((deck, edition), 0)))
            for edition in sorted(changed, key=str)]))
    return switched


@router.post('/{trade_id}/confirm-swap', response_model=ConfirmedSwap)
def confirm_swap(trade_id: UUID, command: ConfirmSwap, user_id: str = Depends(verified_user)):
    """One side confirms the in-person swap for their own inventory, under their own lock only. After
    ``run_trade_step``'s checks (404 TRADE_NOT_FOUND, 409 TRADE_CHANGED, 409 STEP_NOT_ALLOWED, so a side confirms once),
    and before any write: 409 PICKS_OUT_OF_DATE while a pick of theirs is out of date; for a side that gets cards, 404
    LOCATION_NOT_FOUND or 409 UNSORTED_UNAVAILABLE for where they go; then 409 DECK_SWITCH_CHANGED when a Deck switch
    they chose is not offered now (``want_list.deck_switch_candidates``, with at most the offered copies). Their
    ``deck_switches`` are shape-checked before the transaction: 422 INVALID_QUANTITY, 422 DUPLICATE_EDITION, 422
    TOO_MANY_LINES. Then the copies they give leave, the copies they get arrive, their revision moves once, the Deck
    switches apply as Deck List changes (each switched Deck's Deck List revision advances once for the switch; the
    answer's ``switched_decks`` names it and the batch that undoes it), the copies they get beyond their Decks' needs lower their
    Trade Wants, and their swap time is set; when the other side already confirmed, the Trade closes as swapped and the
    other side gets a 'swapped' update. Nothing changes on a refusal, and nothing undoes the swap.
    """
    requested = requested_switches(command)
    switched: list[SwitchedDeck] = []

    def apply(conn, row):
        side = role_of(user_id, row)
        other = other_side(side)
        # Read under the confirmer's own lock, with no FOR UPDATE, before anything is written.
        revision = conn.execute('SELECT revision FROM inventory_owner WHERE user_id = %s',
                                (user_id,)).fetchone()['revision']
        gives = side_gives(conn, row['id'], side)
        if gives and row['id'] in stale_pick_trades(conn, user_id, [row['id']]):
            error(409, 'PICKS_OUT_OF_DATE')
        # The other side's cards, from the Trade's own lines: their account may be gone.
        received = [(line['edition_id'], int(line['quantity'])) for line in conn.execute(
            'SELECT edition_id, quantity FROM trade_line WHERE trade_id = %s AND side = %s ORDER BY position',
            (row['id'], other))]
        # Their Decks' needs for the cards they get, before anything is written: the received copies fill those first,
        # and only the rest lower their Trade Wants (#275). Plain reads under the lock this step took.
        needs = edition_needs(conn, user_id, [edition for edition, _ in received]) if received else {}
        destination = _destination(conn, user_id, command.destination_id) if received else None
        chosen = _chosen_switches(conn, user_id, received, destination, requested)
        before = _line_totals(conn, user_id, chosen)
        new_revision = revision + 1
        if gives:
            items = [(pick['source_location_id'], pick['edition_id'], int(pick['copies'])) for pick in conn.execute(
                """SELECT source_location_id, edition_id, sum(quantity)::bigint AS copies FROM trade_pick
                WHERE trade_id = %s AND side = %s GROUP BY source_location_id, edition_id
                ORDER BY source_location_id, edition_id""", (row['id'], side))]
            # A Holding short of its picked copies can't happen while the picks are current: HoldingShort is a bug,
            # and the whole step rolls back.
            new_revision = take_out(conn, user_id, items, revision)
            conn.execute('DELETE FROM trade_pick WHERE trade_id = %s AND side = %s', (row['id'], side))
        if received:
            add_in(conn, user_id, destination, received, new_revision)
            switched.extend(_switch_decks(conn, user_id, chosen, before))     # after the arrival, before Trade Wants
            lower_trade_wants(conn, user_id, received, needs)
        changes = {f'{side}_swap_at': NOW}
        if row[f'{other}_swap_at'] is not None:
            record_trade_update(conn, row, user_id, 'swapped')
            changes.update(close_trade(conn, row, user_id, 'swapped'))
        return changes

    extra = {'destination_id': None if command.destination_id is None else str(command.destination_id)}
    if requested:
        extra['deck_switches'] = sorted([str(deck), str(from_edition), str(to_edition), str(count)]
                                        for deck, from_edition, to_edition, count in requested)
    return run_trade_step(user_id, trade_id, command, 'confirm_swap', apply, lambda role, row: [user_id], extra,
                          lambda: {'switched_decks': [item.model_dump(mode='json') for item in switched]})
