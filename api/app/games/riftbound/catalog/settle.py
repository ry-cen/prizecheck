"""The owner's command for held cards (#945): list them, show one, accept or reject it. scripts/riftbound_held_cards.py calls
`main` and documents the exit codes; review.decide records the decision and the next load applies it (plan.plan_run).

It runs in a container without a terminal, so it asks nothing. `show` ends with a code for exactly what it showed, and a
decision needs that code: a load may have changed the card, or found another reason to hold it, since the owner looked.
"""
import argparse
import hashlib
import os
import shlex
import unicodedata
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime, timezone
from difflib import SequenceMatcher
from typing import Optional, Tuple

import psycopg

from app.games.riftbound import db

from . import plan, review
from .model import FLAG_IDENTITY_TEXT_CONFLICT, FLAG_PRINTING_DETAILS_DIFFER
from .normalize import DETAIL_FIELDS, compared_text, detail_value

OK, UNREACHABLE, REFUSED, BUSY, CHANGED = range(5)
# As docs/operations/riftbound-dev-enablement.md runs it, with $P set there.
COMMAND = 'bash $P riftbound-tool /app/scripts/riftbound_held_cards.py'
LOCK_TIMEOUT = '10s'
WORDS = {'accept': 'accepted', 'reject': 'rejected'}


@dataclass(frozen=True)
class Listed:                       # the product as the Catalog shows it now
    name: str
    number: str
    set_name: str


@dataclass(frozen=True)
class Ruling:                       # the riftbound_card_decision row of one product in one set
    decision: str
    card_sha256: str
    reasons: Tuple[str, ...]
    card: dict
    note: str
    decided_at: datetime
    since_load: bool                # made after the last load


@dataclass(frozen=True)
class Card:
    """What the owner can decide about one product in one set: the card held there now, or, when none is, the one last
    decided there."""
    source_id: str
    group_id: int
    card_sha256: str
    reasons: Tuple[str, ...]
    card: dict                      # plan.HeldCard.card
    held: bool
    ruling: Optional[Ruling]
    listed: Optional[Listed]

    @property
    def code(self):
        """Names exactly what `show` printed: another reason or another text to compare with gives another code."""
        shown = [self.group_id, self.card_sha256, list(self.reasons), self.card]
        return hashlib.sha256(plan.raw_bytes(shown)).hexdigest()[:8]

    @property
    def awaits_load(self):
        """Whether the next load applies the ruling. For a held card it must cover the card and every reason, as in plan_run."""
        r = self.ruling
        if r is None or not self.held:
            return r is not None and r.since_load
        return r.card_sha256 == self.card_sha256 and (r.decision == 'reject' or set(self.reasons) <= set(r.reasons))


class Refused(Exception):
    """The request can't be done; the message is for the owner."""

    def __init__(self, exit_code, message):
        super().__init__(message)
        self.exit_code = exit_code


# One statement, so a load that commits meanwhile can't show half of its changes. A held card hides the older decision about
# the same product in the same set.
CARDS = '''SELECT c.source_id, c.group_id, c.card_sha256, c.reasons, c.card, c.held,
    d.decision, d.card_sha256 AS decided_sha256, d.reasons AS decided_reasons, d.card AS decided_card, d.note,
    d.decided_at, d.decided_at > s.last_success AS since_load, gp.display_name, gp.collector_number, gp.set_name
  FROM (SELECT source_id, group_id, card_sha256, reasons, card, true AS held FROM riftbound_held_card
        UNION ALL
        SELECT source_id, group_id, card_sha256, reasons, card, false FROM riftbound_card_decision o WHERE NOT EXISTS (
          SELECT 1 FROM riftbound_held_card h WHERE h.source_id = o.source_id AND h.group_id = o.group_id)) c
  CROSS JOIN catalog_state s
  LEFT JOIN riftbound_card_decision d ON d.source_id = c.source_id AND d.group_id = c.group_id
  LEFT JOIN catalog_generation_printing gp
    ON gp.generation_id = s.active_generation AND gp.source_id = c.source_id AND NOT gp.tombstoned'''


def read_cards(conn):
    """Every held or decided card, in the order `list` prints them: by first reason, then set and product."""
    order = list(plan.HOLD_REASONS)
    cards = [Card(r['source_id'], r['group_id'], r['card_sha256'], tuple(r['reasons']), r['card'], r['held'],
                  Ruling(r['decision'], r['decided_sha256'], tuple(r['decided_reasons']), r['decided_card'], r['note'],
                         r['decided_at'], bool(r['since_load'])) if r['decision'] else None,
                  Listed(r['display_name'], r['collector_number'], r['set_name']) if r['set_name'] is not None else None)
             for r in conn.execute(CARDS)]
    return sorted(cards, key=lambda c: (order.index(c.reasons[0]), c.group_id, plan.row_order(c.source_id)))


def printable(text):
    """Text without control and invisible formatting characters. Card text comes from the source, and a terminal obeys them."""
    kinds = ((c, unicodedata.category(c)) for c in text)
    return ''.join(' ' if kind in ('Cc', 'Zl', 'Zp') else c for c, kind in kinds if kind not in ('Cf', 'Cs'))


def say(*lines):
    with suppress(OSError):  # a closed output pipe must not decide whether a decision is recorded
        for line in lines:
            print(printable(line), flush=True)


def in_words(reasons):
    return '; '.join(plan.HOLD_REASONS[code] for code in reasons)


def number_words(number):
    return f'number {number}' if number else 'no number'


def named(name, number, set_name):
    return f'"{name}", {number_words(number)}, {set_name}'


def listed_words(listed):
    return f'in the Catalog as {named(listed.name, listed.number, listed.set_name)}' if listed else 'not in the Catalog'


def quoted(text):
    return f'"{text}"' if text else 'nothing'


def date_words(when):
    return f'{when.astimezone(timezone.utc):%Y-%m-%d %H:%M} UTC'


def ruling_words(ruling):
    return f'{WORDS[ruling.decision]} on {date_words(ruling.decided_at)}, "{ruling.note}"'


def held_line(card):
    line = [card.source_id, card.card['name'], number_words(card.card['number']), card.card['set_name'],
            in_words(card.reasons), 'in the Catalog' if card.listed else 'not in the Catalog']
    if card.awaits_load:
        line.append(f'you {WORDS[card.ruling.decision]} it, which counts from the next card load')
    return ' | '.join(line)


def decided_line(card):
    r = card.ruling
    state = ('counts from the next card load' if card.awaits_load else
             'held again since, so it needs a new decision' if card.held else 'settled')
    return ' | '.join([card.source_id, r.card['name'], number_words(r.card['number']), r.card['set_name'], ruling_words(r),
                       state, 'in the Catalog' if card.listed else 'not in the Catalog'])


def text_differences(text, other):
    """The differing words of two rules texts as a load compares them, as (only in text, only in other) pairs."""
    a, b = compared_text(text).split(), compared_text(other).split()
    return [(' '.join(a[i:j]), ' '.join(b[k:m]))
            for tag, i, j, k, m in SequenceMatcher(None, a, b, autojunk=False).get_opcodes() if tag != 'equal']


def rivals(card, cards):
    """The other held cards that would join the same Card Identity. A decision about one can release or hold the others."""
    return ', '.join(f'{c.source_id} "{c.card["name"]}", {number_words(c.card["number"])}' for c in cards
                     if c.held and c.card['identity_key'] == card.card['identity_key']
                     and (c.source_id, c.group_id) != (card.source_id, card.group_id))


def show_lines(card, cards):
    """Everything stored about one card, with what differs marked, and how to decide about it. `cards` are all of them."""
    shown, other = card.card, card.card['differs_from']

    def row(label, value):
        return f'  {label + ":":<18}{value}'

    lines = [f'{card.source_id}  {shown["name"]}', row('Set', shown['set_name']), row('Number', shown['number'] or 'none'),
             row('Held because' if card.held else 'Was held because', in_words(card.reasons)),
             *(row('The load noted', why) for why in dict.fromkeys(shown['why'])),
             row('Belongs to' if card.listed else 'Would join', shown['joins']), row('Catalog now', listed_words(card.listed))]
    decided = ruling_words(card.ruling) if card.ruling else 'none yet'
    if card.awaits_load:
        decided += '. It counts from the next card load'
    elif card.ruling:
        decided += '. It does not cover the card as it is held now' if card.held else '. Settled'
    lines.append(row('Your decision', decided))
    for name in DETAIL_FIELDS:
        value = shown['details'][name] or 'none'
        if other and detail_value(shown['details'], name) != detail_value(other['details'], name):
            value += f'   <-- differs: {other["details"][name] or "none"} on the other card'
        lines.append(row(name, value))
    lines.append(row('Rules text', shown['rules_text'] or 'none'))
    unexplained = {FLAG_IDENTITY_TEXT_CONFLICT, FLAG_PRINTING_DETAILS_DIFFER} & set(card.reasons)
    if other:
        lines += [f'  The other card, which it differs from: "{other["name"]}", {number_words(other["number"])}',
                  row('Its rules text', other['rules_text'] or 'none')]
        differences = text_differences(shown['rules_text'], other['rules_text'])
        lines += [f'    <-- differs: {quoted(here)} on this card, {quoted(there)} on the other' for here, there in differences]
        if differences:
            unexplained.discard(FLAG_IDENTITY_TEXT_CONFLICT)
        else:
            lines.append('    The two rules texts count as the same.')
        if any(detail_value(shown['details'], name) != detail_value(other['details'], name) for name in DETAIL_FIELDS):
            unexplained.discard(FLAG_PRINTING_DETAILS_DIFFER)
    if unexplained:
        lines.append(f'  Not shown here: another card it differs from ({in_words(sorted(unexplained))}). The load keeps at most one.')
    if others := rivals(card, cards):
        lines.append(f'  Other held cards of that name: {others}')
    return [*lines, f'  Code for the card as shown here: {card.code}',
            *(f'  To {decision}: {COMMAND} {decision} {card.source_id} {card.code} --note "WHY"' for decision in WORDS),
            '  Each shows what it would record. It records only when you add --apply.']


def decision_lines(card, cards, decision, note):
    """What a decision records and what follows from it."""
    shown, now = card.card, card.listed
    lines = [f'  {decision} {card.source_id}, {named(shown["name"], shown["number"], shown["set_name"])}',
             f'  held because: {in_words(card.reasons)}', f'  note: {note}']
    if card.ruling:
        lines.append(f'  in place of your earlier decision: {ruling_words(card.ruling)}')
    if decision == 'accept':
        lines.append('The next card load ' + (
            'updates it in the Catalog, which keeps the name, number and set it shows now: '
            f'{named(now.name, now.number, now.set_name)}.' if now else
            'adds it to the Catalog' + ('.' if shown['joins'] == shown['name'] else f' as a version of "{shown["joins"]}".')))
        lines.append('That load holds it again if the source has changed it by then, or if it finds a difference not shown '
                     'to you.')
    elif now:
        lines.append(f'It stays in the Catalog, as {named(now.name, now.number, now.set_name)}. '
                     'Rejecting it only stops loads from holding it, until the source changes it.')
    else:
        lines.append('It stays out of the Catalog, and loads stop holding it until the source changes it.')
    if others := rivals(card, cards):
        lines.append(f'It can also change what other held cards of that name are compared with, so they may load too: {others}. '
                     'A card that has loaded stays in the Catalog if you change this decision.')
    return [*lines, 'The decision counts from the next card load, which does not need --force. '
                    'Nothing changes on the site before that.']


def list_cards(conn, args):
    cards = read_cards(conn)
    if args.decided:
        cards = sorted((c for c in cards if c.ruling), key=lambda c: c.ruling.decided_at, reverse=True)
        say(f'Your decisions, newest first: {len(cards)}', *map(decided_line, cards))
    else:
        cards = [c for c in cards if c.held]
        say(f'Held for review: {len(cards)}', *map(held_line, cards))
    if cards:
        say(f'To see one and decide: {COMMAND} show ID')


def cards_with(conn, cards, source_id):
    found = [c for c in cards if c.source_id == source_id]
    if not found:
        loaded = conn.execute('''SELECT 1 FROM catalog_generation_printing gp JOIN catalog_state s
            ON s.active_generation = gp.generation_id WHERE gp.source_id = %s''', (source_id,)).fetchone()
        raise Refused(REFUSED, f'Card {source_id} is in the Catalog. It is not held and you never decided about it, so '
                               'there is nothing to settle.' if loaded else
                               f'No held or decided card has the ID {source_id}. The IDs are in: {COMMAND} list')
    return found


def show(conn, args):
    cards = read_cards(conn)
    found = cards_with(conn, cards, args.source_id)
    if len(found) > 1:
        say(f'{args.source_id} is stored for {len(found)} sets. Each has its own code and its own decision.', '')
    for card in found:
        say(*show_lines(card, cards), '')


def settle(conn, args):
    decision, note = args.command, ' '.join(args.note.split())
    if not note:
        raise Refused(REFUSED, 'Nothing was recorded: the note is empty. Say why in --note "..."')
    with conn.transaction():
        if args.apply:
            # The lock a load holds while it applies decisions, and the one decide takes. Until the end of this transaction
            # the card stays as it is checked here.
            conn.execute(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'")
            conn.execute('SELECT 1 FROM catalog_state WHERE singleton FOR UPDATE')
        cards = read_cards(conn)
        card = next((c for c in cards_with(conn, cards, args.source_id) if c.code == args.code.lower()), None)
        if card is None:
            raise Refused(CHANGED, f'Nothing was recorded: {args.code} is not the code of card {args.source_id} as it is '
                                   'stored now. The card or why it is held has changed since it was shown, or the code is '
                                   f'mistyped. Look at it again: {COMMAND} show {args.source_id}')
        say('Recording:' if args.apply else 'This would record:', *decision_lines(card, cards, decision, note))
        if not args.apply:
            say(f'Nothing is recorded yet. To record it: {COMMAND} {decision} {card.source_id} {card.code} '
                f'--note {shlex.quote(note)} --apply')
            return
        review.decide(conn, card.source_id, card.card_sha256, decision, note)
        recorded = next(c for c in read_cards(conn) if (c.source_id, c.group_id) == (card.source_id, card.group_id)).ruling
    say(f'Recorded: {card.source_id} in {recorded.card["set_name"]}, {ruling_words(recorded)}')


def arguments(argv):
    parser = argparse.ArgumentParser(description='List, look at, accept or reject the Riftbound cards held for review.')
    commands = parser.add_subparsers(dest='command', required=True)
    listing = commands.add_parser('list', help='the held cards, sorted by why they are held')
    listing.add_argument('--decided', action='store_true', help='list your decisions instead, also about settled cards')
    listing.set_defaults(run=list_cards)
    showing = commands.add_parser('show', help='everything stored about a card, and the code to decide with')
    showing.set_defaults(run=show)
    showing.add_argument('source_id', metavar='ID', type=printable)
    for decision in WORDS:
        deciding = commands.add_parser(decision, help=f'{decision} a card as show printed it')
        deciding.set_defaults(run=settle)
        deciding.add_argument('source_id', metavar='ID', type=printable)
        deciding.add_argument('code', metavar='CODE', type=printable, help='the code that show printed')
        deciding.add_argument('--note', required=True, type=printable, help='why, for yourself later')
        deciding.add_argument('--apply', action='store_true',
                              help='record it; without this it only prints what it would record')
    return parser.parse_args(argv)


def main(argv=None):
    args = arguments(argv)
    if not os.environ.get('RIFTBOUND_DATABASE_URL'):
        say('RIFTBOUND_DATABASE_URL is not set')
        return UNREACHABLE
    try:
        with db.connect(autocommit=True, connect_timeout=10) as conn:
            args.run(conn, args)
        return OK
    except Refused as refusal:
        say(str(refusal))
        return refusal.exit_code
    except psycopg.errors.LockNotAvailable:
        say('Nothing was recorded: a card load is saving its cards. Try again in a few minutes')
        return BUSY
    except psycopg.Error as error:
        say(f'The database is unreachable or failed ({type(error).__name__}). If you were recording a decision, '
            f'{COMMAND} list --decided shows whether it was recorded')
        return UNREACHABLE
