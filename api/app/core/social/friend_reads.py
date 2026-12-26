"""Friends' cards, game-free (social network #250 and #251, spec "Friend-facing reads: one choke point"). A game serves
the routes; Pokémon's are ``app.games.pokemon.social.friend_reads``. The game decides which Card Editions match a card
the viewer wants and passes them in as data (``reached``), so this module reads no Want List and knows no equivalence.

**A Friend's Collection** (``friend_by_handle``, then ``friend_collection_page``) is a gallery of the Card Editions one
Friend could lend now, each with its spare and in-a-Deck copies, from ``friend_copies`` and nothing else. The Friend is
found by Handle among the viewer's Friends only: an unknown Handle, a collector who isn't a Friend and one with a Block
either way all get the same 404 ``FRIEND_NOT_FOUND`` from the same statements, so the route can't be used to look
collectors up. It answers no Location or Deck, by name or by id; ``test_social_contract`` holds every ``/api/social``
response to that.

- ``show=wanted`` (the default, **On my Want List**) keeps the cards in ``reached``; ``show=all`` keeps every card and
  marks the matching ones ``wanted``.
- ``q`` keeps the cards whose name contains it, comparing letters and digits only, as Catalog's name search does
  (``catalog_search_words``, migration 048).
- Cards come in card order (name, set, collector number), and pages hold ``PAGE_IDENTITIES`` Card Identities each,
  with every matching Edition of those Identities, so one card's Editions are never split over two pages.

**Friends' cards for the Want List** (``want_list_friends``, #251) answers, for each wanted card, the Friends' copies
allowed by the viewer's Will accept choice (``card_accepts.accepts``). **Friends who have this** (``matches``, #251) is
the read behind it and behind the card popup: every Friend's copies of the Editions in ``reached`` with one
``friend_copies`` call, spare copies before copies in a Deck.

The reads run on the caller's connection, under no lock. ``friend_by_handle`` opens its own, so a refusal comes before
the game reads the viewer's Want List.
"""
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

from ..catalog.card_facts import Card, card_facts, sort_facts
from ..trading.card_accepts import accepts
from ..trading.trade_wants import own_rules
from ..inventory.location_tree import error
from ...db import connect
from . import name_rules
from .friend_copies import friend_copies

# How many Card Identities one page of a Friend's Collection holds.
PAGE_IDENTITIES = 30


class FriendCard(BaseModel):
    """One Card Edition a Friend could lend now. ``spare`` and ``in_deck`` are copies: loose or beyond a Deck's own
    line, and held by a Deck for its own line. ``wanted``: it matches a card the viewer's Want List still needs."""
    edition_id: UUID
    name: str
    set_code: str           # The printed set code ("PAL"), or the TCGdex set ID when the set has none (set_codes).
    set_name: str
    collector_number: str
    descriptor: dict
    image_url: str | None
    spare: str
    in_deck: str
    wanted: bool


class FriendCollection(BaseModel):
    """One page of a Friend's Collection. ``collector_id`` addresses the Friend in commands and is never shown."""
    collector_id: str
    handle: str
    display_name: str
    show: Literal['wanted', 'all']
    cards: list[FriendCard]
    next_page: int | None   # The next page's number, or null on the last page.


# A Friend by Handle (case ignored), only when the viewer has an accepted friendship with them and no Block stands
# either way. Anyone else is absent.
FRIEND_BY_HANDLE = """SELECT p.user_id AS collector_id, p.handle, p.display_name
  FROM friends_of(ARRAY[%(viewer)s]::text[]) f JOIN collector_profile p ON p.user_id = f.friend_id
  WHERE p.handle_key = %(key)s"""


def search_key(conn, q: str) -> str:
    """q's letters and digits as Catalog's name search compares them; empty when it has none."""
    return conn.execute("SELECT replace(catalog_search_words(%s), ' ', '') AS key", (q,)).fetchone()['key'] or ''


def friend_by_handle(user_id: str, handle: str) -> dict:
    """The viewer's Friend with this Handle: their ``collector_id``, ``handle`` and ``display_name``. 404
    FRIEND_NOT_FOUND for anyone else, the same for a Handle no collector can have."""
    handle = handle.strip()
    if not name_rules.HANDLE.fullmatch(handle):
        error(404, 'FRIEND_NOT_FOUND')
    with connect() as conn:
        friend = conn.execute(FRIEND_BY_HANDLE, {'viewer': user_id, 'key': handle.lower()}).fetchone()
    if friend is None:
        error(404, 'FRIEND_NOT_FOUND')
    return friend


def friend_collection_page(conn, user_id: str, friend: dict, reached: set[UUID], *, show: Literal['wanted', 'all'],
                           q: str, page: int) -> FriendCollection:
    """One page of the Collection of ``friend``, a row ``friend_by_handle`` answered. ``reached``: the Editions that
    match a card the viewer's Want List still needs, as the game decides it."""
    # A Friend may own thousands of cards the viewer doesn't want, so those are never read to be left out.
    copies = friend_copies(conn, user_id, [friend['collector_id']], None if show == 'all' else reached)
    # More copies than a page holds are found and ordered first, and only the page's cards are read in full.
    long = len(copies) > PAGE_IDENTITIES
    found = (sort_facts if long else card_facts)(conn, [copy.edition_id for copy in copies])
    key = search_key(conn, q) if q.strip() else ''
    # A query of only punctuation has no letters or digits to match: it finds no card, not every card.
    no_match = bool(q.strip()) and key == ''
    shown = [] if no_match else sorted(
        (copy for copy in copies if key in found[copy.edition_id].search_key),
        key=lambda copy: found[copy.edition_id].order())
    identities = list(dict.fromkeys(found[copy.edition_id].identity_id for copy in shown))
    on_page = set(identities[page * PAGE_IDENTITIES:(page + 1) * PAGE_IDENTITIES])
    listed = [copy for copy in shown if found[copy.edition_id].identity_id in on_page]
    cards = card_facts(conn, [copy.edition_id for copy in listed]) if long else found

    def card(copy) -> FriendCard:
        facts = cards[copy.edition_id]
        return FriendCard(edition_id=facts.edition_id, name=facts.name, set_code=facts.set_code,
                          set_name=facts.set_name, collector_number=facts.collector_number,
                          descriptor=facts.descriptor, image_url=facts.image_url, spare=str(copy.spare),
                          in_deck=str(copy.in_deck), wanted=copy.edition_id in reached)

    return FriendCollection(
        collector_id=friend['collector_id'], handle=friend['handle'], display_name=friend['display_name'], show=show,
        cards=[card(copy) for copy in listed],
        next_page=page + 1 if len(identities) > (page + 1) * PAGE_IDENTITIES else None)


class FriendCopy(BaseModel):
    """One Friend's copies of one Card Edition that matches what the viewer asked about. ``other_printing``: the
    Edition is of another Card Printing, so its set and number are worth showing.
    ``collector_id`` addresses the Friend in commands (Ask to borrow, #252) and is never shown."""
    collector_id: str
    handle: str
    display_name: str
    edition_id: UUID
    name: str
    set_code: str
    collector_number: str
    descriptor: dict
    other_printing: bool
    spare: str
    in_deck: str


class WantedCard(BaseModel):
    """The Friends' copies that match one card of the Want List's combined total (``edition_id`` is that card)."""
    edition_id: UUID
    copies: list[FriendCopy]


class WantListMatches(BaseModel):
    """Friends' cards for the Want List in scope: only the cards with at least one Friend's copy, in Edition id order.
    ``has_friends`` is false when the viewer has no Friends, so the page can leave Get from Friends out."""
    has_friends: bool
    cards: list[WantedCard]


class CardMatches(BaseModel):
    """Friends' copies of one Card Printing (the card popup), under the viewer's ``printings`` choice."""
    has_friends: bool
    copies: list[FriendCopy]


# The viewer's Friends with their Handles and Display Names.
FRIEND_PROFILES = """SELECT p.user_id AS collector_id, p.handle, p.display_name
  FROM friends_of(ARRAY[%s]::text[]) f JOIN collector_profile p ON p.user_id = f.friend_id"""


def matches(conn, user_id: str, reached: dict[UUID, dict[UUID, bool]]) -> tuple[bool, dict[UUID, list[FriendCopy]]]:
    """Whether the viewer has Friends, and for each wanted Edition the Friends' copies of the Editions it reaches: one
    ``friend_copies`` read for every Friend and Edition. Copies come spare first (a copy with spare copies before one
    whose copies are all in a Deck), then the wanted card's own Printing first, then by Friend (Display Name, Handle),
    then in card order."""
    friends = {row['collector_id']: row for row in conn.execute(FRIEND_PROFILES, (user_id,))}
    editions = {edition for reaches in reached.values() for edition in reaches}
    if not friends or not editions:
        return bool(friends), {}
    found = [copy for copy in friend_copies(conn, user_id, None, sorted(editions)) if copy.friend_id in friends]
    cards = card_facts(conn, [copy.edition_id for copy in found])
    by_edition: dict[UUID, list] = {}
    for copy in found:
        by_edition.setdefault(copy.edition_id, []).append(copy)
    answer: dict[UUID, list[FriendCopy]] = {}
    for wanted, reaches in reached.items():
        rows = [(copy, reaches[edition]) for edition in reaches for copy in by_edition.get(edition, [])]
        rows.sort(key=lambda item: (item[0].spare == 0, item[1], friends[item[0].friend_id]['display_name'].casefold(),
                                    friends[item[0].friend_id]['handle'].casefold(), cards[item[0].edition_id].order()))
        if rows:
            answer[wanted] = [friend_copy(friends[copy.friend_id], cards[copy.edition_id], copy, other)
                              for copy, other in rows]
    return True, answer


def friend_copy(friend, card: Card, copy, other: bool) -> FriendCopy:
    return FriendCopy(collector_id=friend['collector_id'], handle=friend['handle'],
                      display_name=friend['display_name'], edition_id=card.edition_id, name=card.name,
                      set_code=card.set_code, collector_number=card.collector_number, descriptor=card.descriptor,
                      other_printing=other, spare=str(copy.spare), in_deck=str(copy.in_deck))


def want_list_friends(conn, user_id: str, wanted: list[UUID]) -> WantListMatches:
    """The Friends' copies allowed by the viewer's Will accept choice for each ``wanted`` Edition, the cards their Want
    List still needs."""
    rules = own_rules(conn, user_id)
    accepted = accepts(conn, {edition: rules.get(edition, 'edition') for edition in wanted})
    cards = card_facts(conn, {edition for editions in accepted.values() for edition in editions})
    reached = {wanted: {edition: cards[edition].printing_id != cards[wanted].printing_id
                        for edition in editions} for wanted, editions in accepted.items()}
    has_friends, found = matches(conn, user_id, reached)
    return WantListMatches(has_friends=has_friends, cards=[WantedCard(edition_id=edition, copies=found[edition])
                                                           for edition in sorted(found)])
