"""Decklist Import and the Deck List's text export for a game the core serves (M6 item 6 in #683): the game-free half of
Pokémon's ``games/pokemon/imports/deck_import.py`` and its exports, without a Target Format, owned-copies allocation,
prices, Published Decks or a marketplace format. A game mounts it through ``Capability.DECKLIST`` and supplies its line
grammar, matcher and default Edition (``DecklistRules``).

- ``POST /api/decks/import/review`` reads a pasted list (``decklist_text`` with the game's grammar), matches each card
  line against the active catalog (the game's ``match``) and says which Card Edition each line becomes: the
  collector's, else the game's default for the card. It is read-only and stateless: the screen posts again with the
  collector's fixes so far (drop a line, pick a card, choose an Edition). It is a POST only because the text is long.
  With a ``deck_id`` it reviews that Deck's new Deck List: ``replace`` carries the Deck List revision, the current lines
  and the batch saving sends. Replace has no route of its own: the web saves through the Deck List changes batch at
  that revision (409 STALE_DECK_LIST when the list moved since), and its Undo is the inverse batch. Nothing moves, and
  the answer says nothing about the Deck's copies beyond the new list.
- ``POST /api/decks/import`` creates a Deck with its Deck List lines in one transaction, idempotently, like every
  Location and Deck List command. It trusts the Editions it is sent and never reads the text again.
- ``GET /api/decks/{deck_id}/text-export`` is the Deck List as text a decklist import reads back: one line per card
  with its exact quantity over all its Editions.
"""
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.catalog.card_facts import number_order
from app.core.decks.decklist_rules import DecklistRules
from app.core.decks.decklist_text import MAX_CARD_LINES, CardLine, DecklistGrammar, TooLong, TooManyLines, read, read_line
from app.core.decks.ownership import LineOwnership
from app.core.decks.routes import DeckListView, deck_list_parts
from app.core.decks.store import (MAX_DECK_LIST_CHANGES, advance_deck_list_revision, keep_response,
                                  read_deck_list_revision, require_deck)
from app.core.game_runtime import GameRuntime, game_runtime, verified_user
from app.core.imports.collection_draft import editions_of
from app.core.inventory.collection import edition_display
from app.core.inventory.inventory_core import quantity as parse_quantity
from app.core.inventory.location_tree import TreeNode, check_name, cleaned_name, error, node_model, owner_and_rows, replay

router = APIRouter(prefix='/api/decks', tags=['decks'])

LineStatus = Literal['matched', 'by_name', 'picked', 'ambiguous', 'not_found', 'dropped']
# The statuses Save waits for: the collector picks a card or drops the line.
NEEDS_YOU = ('ambiguous', 'not_found')
# A card line's printing, as the review shows it.
CARDS = """SELECT gp.printing_id,gp.display_name,gp.set_name,coalesce(sc.code,'') AS code,gp.collector_number
  FROM catalog_generation_printing gp LEFT JOIN catalog_set_code sc ON sc.set_id=gp.set_id
  WHERE gp.generation_id=%s AND gp.printing_id=ANY(%s::uuid[]) AND NOT gp.tombstoned"""
# The Printing of each active Edition of a Printing that isn't withdrawn.
EDITION_PRINTINGS = """SELECT ge.edition_id,ge.printing_id FROM catalog_generation_edition ge
  JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
  WHERE ge.generation_id=%s AND ge.edition_id=ANY(%s::uuid[]) AND ge.active AND NOT gp.tombstoned"""


class DecklistFix(BaseModel):
    """One collector choice for one card line: exactly one of ``drop``, ``printing_id`` and ``edition_id``."""
    line: int = Field(ge=1)
    drop: bool = False
    printing_id: UUID | None = None   # this card, at the game's default Edition
    edition_id: UUID | None = None    # this Card Edition (on a matched line, an Edition of its card)


class ReviewDecklist(BaseModel):
    text: str
    fixes: list[DecklistFix] = Field(default_factory=list, max_length=MAX_CARD_LINES)
    # Replace: the caller's Deck whose Deck List the paste replaces (404 DECK_NOT_FOUND otherwise). None reviews a new
    # Deck.
    deck_id: UUID | None = None


class DecklistCard(BaseModel):
    printing_id: UUID
    name: str
    set_code: str              # the set's printed code, or '' when the catalog has none
    set_name: str
    collector_number: str


class DecklistEdition(BaseModel):
    """One active Edition of the line's card, in catalog order, for the Edition chooser."""
    edition_id: UUID
    descriptor: dict


class DecklistLine(BaseModel):
    line: int                  # the line number in the pasted text, from 1; fixes name it
    text: str                  # the line as pasted
    section: str | None        # the section header above it; None before any header
    quantity: str
    name: str                  # the pasted name; with no set code and number, everything after the quantity
    set_code: str | None       # the pasted set token; None when the line has none
    number: str | None
    status: LineStatus
    card: DecklistCard | None              # the card the line resolved to; None when it needs the collector or is dropped
    candidates: list[DecklistCard]         # ambiguous: the cards to pick from
    editions: list[DecklistEdition]        # the card's active Editions; empty without a card
    edition_id: UUID | None                # the Edition the line becomes; None without a card


class DecklistIgnoredLine(BaseModel):
    line: int
    text: str


class DecklistEntry(BaseModel):
    edition_id: UUID
    quantity: str


class DecklistTotals(BaseModel):
    card_lines: int    # card lines, read or not
    cards: str         # copies on every line not dropped, resolved or not; never a header's number
    ignored: int       # ignored lines
    to_resolve: int    # lines that need the collector (Pick one, Not found)


class DecklistReplace(BaseModel):
    """What saving a Replace sends, read in the review's snapshot."""
    deck_id: UUID
    name: str                        # the Deck's name
    deck_list_revision: int          # the Deck List revision saving sends; STALE_DECK_LIST if it moved since
    current: list[DecklistEntry]     # the Deck List at that revision, in Edition order; Undo restores it
    # The batch saving sends: every Edition of ``deck_list`` at its total, in that order, then "0" for every current
    # line the new list doesn't name, in Edition order. Its length counts against MAX_DECK_LIST_CHANGES.
    changes: list[DecklistEntry]


class DecklistReview(BaseModel):
    lines: list[DecklistLine]
    ignored: list[DecklistIgnoredLine]
    deck_list: list[DecklistEntry]   # what saving would write: resolved lines merged by Edition, in paste order
    totals: DecklistTotals
    catalog_revision: int
    replace: DecklistReplace | None = None


class ImportDecklist(BaseModel):
    name: str
    lines: list[DecklistEntry] = Field(max_length=MAX_DECK_LIST_CHANGES)
    idempotency_key: UUID


class DecklistImportResult(BaseModel):
    """The new Deck's Location node and inventory revision (as Create Deck answers) with its Deck List and ownership."""
    location: TreeNode
    owner_revision: int
    deck_list: DeckListView
    ownership: list[LineOwnership]


class DecklistExport(BaseModel):
    text: str                  # one line per card, without a trailing line break; '' for an empty Deck List
    total_copies: str
    deck_list_revision: int


def rules_of(game: GameRuntime) -> DecklistRules:
    """The game's Decklist rules; an app that mounts these routes without them fails closed (500)."""
    if game.decklist is None:
        raise RuntimeError(f'{game.game} serves no Decklist Import')
    return game.decklist()


# --- the review --------------------------------------------------------------------------------------------------

def _fixes(command: ReviewDecklist, cards: list[CardLine]) -> dict[int, DecklistFix]:
    """The fixes by line number. A fix must name a card line, once, with exactly one choice (422 INVALID_FIX)."""
    lines = {card.line for card in cards}
    found: dict[int, DecklistFix] = {}
    for fix in command.fixes:
        choices = [fix.drop, fix.printing_id is not None, fix.edition_id is not None].count(True)
        if fix.line not in lines or fix.line in found or choices != 1:
            error(422, 'INVALID_FIX')
        found[fix.line] = fix
    return found


def _matched(match) -> LineStatus:
    return 'by_name' if match.by_name else 'matched'


def _resolve(match, fix: DecklistFix | None, edition_printing: dict[UUID, UUID]):
    """(status, Printing, the collector's Edition) for one card line after its fix. A resolved line keeps its status when
    the fix names its own card; any other card makes it picked."""
    own = match.printing_id
    if fix is not None and fix.drop:
        return 'dropped', None, None
    if fix is not None and fix.printing_id is not None:
        return (_matched(match) if fix.printing_id == own else 'picked'), fix.printing_id, None
    if fix is not None and fix.edition_id is not None:
        printing = edition_printing[fix.edition_id]
        if own is not None and printing != own:
            # The Edition chooser lists the line's own card's Editions; another card is picked by printing_id.
            error(422, 'INVALID_FIX')
        return ('picked' if own is None else _matched(match)), printing, fix.edition_id
    if own is None:
        return ('ambiguous' if match.candidates else 'not_found'), None, None
    return _matched(match), own, None


def _cards(conn, generation, printing_ids) -> dict[UUID, DecklistCard]:
    if not printing_ids or generation is None:
        return {}
    return {row['printing_id']: DecklistCard(printing_id=row['printing_id'], name=row['display_name'],
                                             set_code=row['code'], set_name=row['set_name'],
                                             collector_number=row['collector_number'])
            for row in conn.execute(CARDS, (generation, list(printing_ids)))}


def _replaced(conn, user_id: str, deck_id: UUID) -> tuple[str, int, dict[UUID, int]]:
    """The Deck's name, Deck List revision and lines, or 404 DECK_NOT_FOUND for a missing, foreign or non-Deck
    Location. Read in the review's snapshot, with no lock: saving checks the revision."""
    deck = conn.execute("SELECT name FROM location WHERE owner_id=%s AND id=%s AND kind='deck'",
                        (user_id, deck_id)).fetchone()
    if deck is None:
        error(404, 'DECK_NOT_FOUND')
    lines = {row['edition_id']: row['quantity'] for row in conn.execute(
        'SELECT edition_id,quantity FROM deck_list_line WHERE owner_id=%s AND deck_id=%s ORDER BY edition_id',
        (user_id, deck_id))}
    return deck['name'], read_deck_list_revision(conn, user_id, deck_id), lines


def _replace(deck_id: UUID, replaced: tuple[str, int, dict[UUID, int]], deck_list: dict[UUID, int]) -> DecklistReplace:
    name, revision, current = replaced
    removed = sorted(edition for edition in current if edition not in deck_list)
    return DecklistReplace(
        deck_id=deck_id, name=name, deck_list_revision=revision,
        current=[DecklistEntry(edition_id=edition, quantity=str(quantity)) for edition, quantity in current.items()],
        changes=[*(DecklistEntry(edition_id=edition, quantity=str(quantity)) for edition, quantity in deck_list.items()),
                 *(DecklistEntry(edition_id=edition, quantity='0') for edition in removed)])


@router.post('/import/review', response_model=DecklistReview)
def review_decklist(command: ReviewDecklist, user_id: str = Depends(verified_user),
                    game: GameRuntime = Depends(game_runtime)):
    rules = rules_of(game)
    try:
        reading = read(command.text, rules.grammar)
    except TooLong:
        error(422, 'IMPORT_TOO_LONG')
    except TooManyLines:
        error(422, 'IMPORT_TOO_MANY_LINES')
    cards = list(reading.cards)
    fixes = _fixes(command, cards)
    # One read-only snapshot: the Deck being replaced, the matches, the fixes' cards and every resolved card's Editions.
    with game.connect() as conn, conn.transaction():
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
        replaced = _replaced(conn, user_id, command.deck_id) if command.deck_id is not None else None
        state = conn.execute('SELECT active_generation,revision FROM catalog_state WHERE singleton').fetchone()
        generation = state['active_generation']
        matches = dict(zip((card.line for card in cards), rules.match(conn, generation, cards) if cards else []))
        fixed_editions = [fix.edition_id for fix in fixes.values() if fix.edition_id is not None]
        edition_printing = {row['edition_id']: row['printing_id'] for row in conn.execute(
            EDITION_PRINTINGS, (generation, fixed_editions))} if fixed_editions and generation is not None else {}
        if any(edition not in edition_printing for edition in fixed_editions):
            error(422, 'EDITION_UNAVAILABLE')
        resolved = {card.line: _resolve(matches[card.line], fixes.get(card.line), edition_printing) for card in cards}
        chosen = {printing for _, printing, _ in resolved.values() if printing is not None}
        editions = editions_of(conn, generation, chosen)
        if any(fix.printing_id is not None and fix.printing_id not in editions for fix in fixes.values()):
            error(422, 'PRINTING_UNAVAILABLE')
        candidates = {candidate for card in cards if resolved[card.line][0] == 'ambiguous'
                      for candidate in matches[card.line].candidates}
        shown = _cards(conn, generation, chosen | candidates)
    lines, deck_list = [], {}
    for card in cards:
        status, printing, edition = resolved[card.line]
        if printing is not None:
            edition = edition or rules.edition(editions[printing])
            deck_list[edition] = deck_list.get(edition, 0) + card.quantity
        lines.append(DecklistLine(
            line=card.line, text=card.text, section=card.section, quantity=str(card.quantity), name=card.name,
            set_code=card.set_code, number=card.number, status=status,
            card=shown[printing] if printing is not None else None,
            candidates=[shown[candidate] for candidate in matches[card.line].candidates if candidate in shown]
            if status == 'ambiguous' else [],
            editions=[DecklistEdition(edition_id=choice['edition_id'],
                                      descriptor=rules.public_descriptor(choice['descriptor']))
                      for choice in editions[printing]] if printing is not None else [],
            edition_id=edition if printing is not None else None))
    return DecklistReview(
        lines=lines, ignored=[DecklistIgnoredLine(line=line.line, text=line.text) for line in reading.ignored],
        deck_list=[DecklistEntry(edition_id=edition, quantity=str(quantity)) for edition, quantity in deck_list.items()],
        totals=DecklistTotals(card_lines=len(cards),
                              cards=str(sum(card.quantity for card in cards if resolved[card.line][0] != 'dropped')),
                              ignored=len(reading.ignored),
                              to_resolve=sum(1 for card in cards if resolved[card.line][0] in NEEDS_YOU)),
        catalog_revision=state['revision'],
        replace=_replace(command.deck_id, replaced, deck_list) if replaced is not None else None)


# --- creating the Deck -------------------------------------------------------------------------------------------

@router.post('/import', response_model=DecklistImportResult, status_code=201)
def import_decklist(command: ImportDecklist, user_id: str = Depends(verified_user),
                    game: GameRuntime = Depends(game_runtime)):
    """Create a Deck with its Deck List lines in one transaction (no moment exists in which the Deck is empty). The name
    is checked as Create Deck checks it; every Edition must be active, of a Printing that isn't withdrawn (422
    EDITION_UNAVAILABLE), and appear once (422 DUPLICATE_EDITION). An empty list creates an empty Deck. The response is
    Create Deck's with the Deck List and its ownership, stored once for replay; the inventory revision advances once."""
    name = cleaned_name(command.name)
    totals: dict[UUID, int] = {}
    for line in command.lines:
        if line.edition_id in totals:
            error(422, 'DUPLICATE_EDITION')
        totals[line.edition_id] = parse_quantity(line.quantity)
    # The order of the lines doesn't matter, so the stored request is sorted: the same list in another order replays.
    payload = {'action': 'import_deck', 'name': name,
               'lines': sorted([str(edition), str(quantity)] for edition, quantity in totals.items())}
    with game.connect() as conn, conn.transaction():
        _, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        # Replay comes before the name check: after the first success the name is taken by this very Deck.
        digest, previous = replay(conn, user_id, command.idempotency_key, payload)
        if previous:
            return previous
        check_name(name, None, rows)
        if totals:
            state = conn.execute('SELECT active_generation FROM catalog_state WHERE singleton FOR SHARE').fetchone()
            available = conn.execute(f'SELECT count(*) AS n FROM ({EDITION_PRINTINGS}) found',
                                     (state['active_generation'], list(totals))).fetchone()['n']
            if available != len(totals):
                error(422, 'EDITION_UNAVAILABLE')
        # The database gives the new Deck its Deck List (migration 029).
        row = conn.execute("""INSERT INTO location(id,owner_id,name,kind)
          VALUES (%s,%s,%s,'deck') RETURNING id,name,kind,parent_id,version""", (uuid4(), user_id, name)).fetchone()
        rows[row['id']] = row
        if totals:
            conn.execute("""INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity)
              SELECT %s,%s,edition_id,quantity FROM unnest(%s::uuid[],%s::bigint[]) AS line(edition_id,quantity)""",
                         (user_id, row['id'], list(totals), list(totals.values())))
            advance_deck_list_revision(conn, user_id, row['id'])
        revision = conn.execute('UPDATE inventory_owner SET revision=revision+1 WHERE user_id=%s RETURNING revision',
                                (user_id,)).fetchone()['revision']
        return keep_response(conn, user_id, command.idempotency_key, digest, DecklistImportResult(
            location=node_model(row, rows), owner_revision=revision, **deck_list_parts(conn, user_id, row['id'])))


# --- the text export ---------------------------------------------------------------------------------------------

def export_line(quantity: int, name: str, set_code: str, number: str, grammar: DecklistGrammar) -> str:
    """One card's export line: "3 Fiery Blade OGN 027/298" when the game's grammar reads its name, set code and number
    back from it, else "3 Fiery Blade", which a decklist import matches by name. The quantity is exact."""
    name = ' '.join(name.split())
    if set_code and number:
        tail = f'{name} {set_code} {" ".join(number.split())}'
        back = read_line(1, f'1 {tail}', grammar)
        if isinstance(back, CardLine) and (back.name, back.set_code) == (name, set_code):
            return f'{quantity} {tail}'
    return f'{quantity} {name}'


@router.get('/{deck_id}/text-export', response_model=DecklistExport)
def export_decklist(deck_id: UUID, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    """The whole Deck List as text, one line per card summing its Editions, by name, set and number. Holdings and
    ownership play no part."""
    rules = rules_of(game)
    with game.connect() as conn, conn.transaction():
        _, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        require_deck(rows, deck_id)
        revision = read_deck_list_revision(conn, user_id, deck_id)
        lines = conn.execute('SELECT edition_id,quantity FROM deck_list_line WHERE owner_id=%s AND deck_id=%s',
                             (user_id, deck_id)).fetchall()
        display = edition_display(conn, [line['edition_id'] for line in lines])
    cards: dict[UUID, tuple[dict, int]] = {}
    for line in lines:
        shown = display[line['edition_id']]
        _, copies = cards.get(shown['printing_id'], (shown, 0))
        cards[shown['printing_id']] = (shown, copies + line['quantity'])
    ordered = sorted(cards.values(), key=lambda card: (card[0]['printing_name'].casefold(), card[0]['set_code'] or '',
                                                       number_order(card[0]['collector_number']),
                                                       str(card[0]['printing_id'])))
    return DecklistExport(
        text='\n'.join(export_line(copies, shown['printing_name'], shown['set_code'] or '', shown['collector_number'],
                                   rules.grammar) for shown, copies in ordered),
        total_copies=str(sum(copies for _, copies in ordered)), deck_list_revision=revision)
