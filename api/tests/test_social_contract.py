"""No ``/api/social`` response can carry a Location or a Deck (social network #250, ADR 0014, spec "Friend-facing reads:
one choke point").

Friends see only what a collector could lend now, never where it is. ``friend_copies`` answers no Location or Deck, and
this test is the guard behind it against future edits: it walks the generated OpenAPI schema of every response of every
``/api/social`` route, through every ``$ref``, array, union and map, and fails on any field named for a Location or a
Deck. A name is split into words (snake_case and camelCase); a word from ``FORBIDDEN`` fails it.

A ``$ref`` is followed only after its component's own name passes the same words, so a ``source`` field that points at
a ``DeckSummary {id, name}`` fails. Any word containing ``deck`` or ``location`` fails too (``decklist``). An object
schema that is free-form (``additionalProperties: true``, or no ``properties`` at all) could carry anything, so it fails
unless ``OPAQUE`` names it.

``ALLOWED`` holds the one exception, ``in_deck``: a count of copies a Deck holds for its own line ("1 in a Deck"),
never which Deck. It must stay a string count. Anything else that needs one of these words in its name is a change to
the privacy rule and needs the owner's say, not an entry here.
"""
import ast
import json
import re
from importlib.util import resolve_name
from pathlib import Path

from app.main import app

APP = Path(__file__).resolve().parents[1] / 'app'
SOCIAL = APP / 'core/social'
# Reads of inventory tables, schema-qualified, quoted, ONLY or comma-joined too. Matched against the string constants of
# a module (and the pieces of its f-strings), never its docstrings. A collector's own Trade Wants and Will accept choices
# (trading #268) count as inventory: in the social area only the choke point may read them.
INVENTORY_TABLE = re.compile(
    r'(?:\bFROM|\bJOIN|,)\s+(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?'
    r'(?:holding|deck_list_line|deck_list|location|borrowed_holding|trade_want|trade_accept)"?\b',
    re.IGNORECASE)
# The rules over a collector's own Locations that the choke point's statements call: hidden Locations (migration 101),
# For trade Locations (140) and the listable rule (142, trading #269). Matched against the whole source text, docstrings
# and comments too, so a social module's prose must never write one of these names followed by an open parenthesis.
HIDDEN_CALL = re.compile(r'\b(?:hidden_location(?:s|_ids)|for_trade_locations|trade_listable)\s*\(')
# Calls of migration 142's placement rule and listable rule (trading #268, ADR 0015) and of migration 140's For trade
# rule, matched against string constants only (SQL text and f-string pieces, never docstrings), as inventory_reads
# matches: no error message or other string may write a call form. Only these modules may call them: counts for one
# owner, and the choke point for Friends, for the placement rule; the Trade List and the choke point for the listable
# rule (trading #269); the Trade List alone for the For trade rule. The choke point calls the placement rule for its
# Friend wants read (trading #276).
RESERVING_PICKS_CALL = re.compile(r'\breserving_picks\s*\(')
# Open discovery (trading #297): only core/social/discovery.py may name the setting, the zip centroids or the open view in
# SQL. Matched against string constants, never docstrings.
DISCOVERY_TABLE = re.compile(
    r'(?:\bFROM|\bJOIN|\bUPDATE|\bINTO|\bUSING|\bTRUNCATE(?:\s+TABLE)?|\bLATERAL|,|\()\s*(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?'
    r'(?:discovery_setting|zip_centroid|open_discovery)"?\b', re.IGNORECASE)
DISCOVERY_CALLERS = {'core/social/discovery.py'}
# (The exact-set test below already fails a future reports.py that names a discovery table.)
# The reach rule (trading #299, migration 148): only the choke point (the Trade List and wants statements) and
# core/social/discovery.py (``reach``, and #300's nearby search) may call ``trade_reach`` or ``nearby_collectors``. Matched
# against string constants only, so no message or other string may write a call form.
REACH_CALL = re.compile(r'\b(?:trade_reach|nearby_collectors)\s*\(')
REACH_CALLERS = {'core/social/friend_copies.py', 'core/social/discovery.py'}
# Conversations (trading #298): only core/social/conversations.py (and the future reports module) may name the message and
# member tables in SQL. Matched against string constants, never docstrings.
MESSAGE_TABLE = re.compile(
    r'(?:\bFROM|\bJOIN|\bUPDATE|\bINTO|\bUSING|\bTRUNCATE(?:\s+TABLE)?|\bLATERAL|,|(?<!%)\()\s*(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?'
    r'(?:message|conversation_member)"?\b', re.IGNORECASE)
MESSAGE_CALLERS = {'core/social/conversations.py', 'core/social/reports.py'}
LISTABLE_CALL = re.compile(r'\btrade_listable\s*\(')
FOR_TRADE_CALL = re.compile(r'\bfor_trade_locations\s*\(')
RESERVING_PICKS_CALLERS = {'core/social/counts.py', 'core/social/friend_copies.py'}
LISTABLE_CALLERS = {'core/trading/trade_list.py', 'core/social/friend_copies.py'}
FOR_TRADE_CALLERS = {'core/trading/trade_list.py'}
# A read of several collectors' inventory in one statement (ADR 0015): a string constant that reads an inventory table
# and filters on a list of owners or borrowers. Only the choke point may write one. Owner and admin aggregate reads in
# another form are exempt by the ADR, and review catches the forms this misses (IN lists, joins, split constants).
SEVERAL_OWNERS_TABLE = re.compile(
    r'(?:\bFROM|\bJOIN|,)\s+(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?(?:holding|deck_list_line|location|borrowed_holding)"?\b',
    re.IGNORECASE)
SEVERAL_OWNERS_FILTER = re.compile(r'\b(?:owner_id|borrower_id)\s*=\s*ANY\s*\(', re.IGNORECASE)

FORBIDDEN = frozenset({'location', 'locations', 'deck', 'decks', 'leaf', 'leaves', 'unsorted',
                       'binder', 'shelf', 'storage'})
ALLOWED = {'in_deck': {'type': 'string'}}
# Free-form objects a social response may hold, as (component, field): Catalog's card descriptor, a document of card
# facts that names no Location or Deck.
# ``ValidationError.ctx`` is FastAPI's own 422 body (the error's context, as the framework builds it): no social code
# fills it with a Location or a Deck.
OPAQUE = {('FriendCard', 'descriptor'), ('FriendCopy', 'descriptor'), ('LoanCard', 'descriptor'),
          ('FriendTradeCard', 'descriptor'), ('TradeCard', 'descriptor'), ('TradeMatchCard', 'descriptor'),
          ('TradeCardOffer', 'descriptor'), ('ValidationError', 'ctx')}


def words(name: str) -> set[str]:
    """The words of a field name: snake_case, kebab-case and camelCase, lower-cased."""
    spaced = re.sub(r'([a-z0-9])([A-Z])', r'\1 \2', name)
    return {word.lower() for word in re.split(r'[^A-Za-z0-9]+', spaced) if word}


def name_refused(name: str) -> bool:
    """Whether a field or component name is named for a Location or a Deck: a forbidden word, or any word that
    contains ``deck`` or ``location`` (``decklist``)."""
    found = words(name)
    return bool(found & FORBIDDEN) or any('deck' in word or 'location' in word for word in found)


def is_opaque(schema: dict) -> bool:
    """An object schema that says nothing of what it holds."""
    return schema.get('additionalProperties') is True or not schema.get('properties')


def nodes(schema, components, path='', seen=None, owner='', via=''):
    """Every (kind, path, name, schema, owner) the schema can hold, at any depth. ``field``: a property. ``ref``: a
    component reached by ``$ref`` (named ``name``). ``object``: an object schema, ``name`` the field it is the value of,
    ``owner`` the component it is in."""
    seen = set() if seen is None else seen
    if not isinstance(schema, dict):
        return
    if '$ref' in schema:
        name = schema['$ref'].split('/')[-1]
        yield 'ref', path, name, schema, owner
        if name not in seen:
            yield from nodes(components[name], components, f'{path}<{name}>', seen | {name}, name, via)
        return
    if schema.get('type') == 'object' or 'properties' in schema or schema.get('additionalProperties') is not None:
        yield 'object', path, via, schema, owner
    for field, value in (schema.get('properties') or {}).items():
        yield 'field', path, field, value, owner
        yield from nodes(value, components, f'{path}.{field}', seen, owner, field)
    for key in ('items', 'additionalProperties', 'not'):
        if isinstance(schema.get(key), dict):
            yield from nodes(schema[key], components, f'{path}[{key}]', seen, owner, via)
    for key in ('anyOf', 'oneOf', 'allOf', 'prefixItems'):
        for part in schema.get(key) or []:
            yield from nodes(part, components, path, seen, owner, via)


def fields(schema, components):
    """(path, field name, field schema) for every field the schema can hold, at any depth."""
    for kind, path, name, value, _ in nodes(schema, components):
        if kind == 'field':
            yield path, name, value


def refused(schema, components) -> list[str]:
    found = []
    for kind, path, name, value, owner in nodes(schema, components):
        if kind == 'ref':
            if name_refused(name):
                found.append(f'{path}<{name}> (component name)')
        elif kind == 'object':
            if is_opaque(value) and (owner, name) not in OPAQUE:
                found.append(f'{path} (free-form object)')
        elif name in ALLOWED:
            if {key: value.get(key) for key in ALLOWED[name]} != ALLOWED[name]:
                found.append(f'{path}.{name} must stay a string count')
        elif name_refused(name):
            found.append(f'{path}.{name}')
    return found


def string_constants(source: str) -> list[str]:
    """Every string constant of a module's source and every piece of its f-strings, docstrings left out: its SQL and
    its messages."""
    tree = ast.parse(source)
    docstrings = {id(node.body[0].value) for node in ast.walk(tree)
                  if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))
                  and node.body and isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant)}
    return [node.value for node in ast.walk(tree)
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstrings]


def inventory_reads(source: str) -> bool:
    """Whether a module's source reads an inventory table or calls a rule over a collector's Locations: a table after
    FROM, JOIN or a comma in any string constant (docstrings left out) or f-string piece, or a call of the hidden, For
    trade or listable rule anywhere in the source."""
    if HIDDEN_CALL.search(source):
        return True
    return any(INVENTORY_TABLE.search(text) for text in string_constants(source))


def several_owners_reads(source: str) -> bool:
    """Whether a module has a string constant (docstrings left out) or f-string piece that reads an inventory table and
    filters on a list of owners or borrowers (``owner_id = ANY(``)."""
    return any(SEVERAL_OWNERS_TABLE.search(text) and SEVERAL_OWNERS_FILTER.search(text)
               for text in string_constants(source))


def callers(pattern: re.Pattern) -> set[str]:
    """The modules under ``api/app``, relative to it, with a string constant that matches ``pattern``."""
    return {str(path.relative_to(APP)) for path in APP.rglob('*.py')
            if any(pattern.search(text) for text in string_constants(path.read_text(encoding='utf-8')))}


def app_imports(source: str, package: str) -> set[tuple[str, str]]:
    """(module, name) of every import inside the app by a module of ``package``, both absolute: ``from ..decks import x``
    in ``app.core.social`` is ('app.core.decks', 'x'), and a plain ``import app.x`` is ('app.x', '*')."""
    found = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.ImportFrom):
            module = resolve_name('.' * node.level + (node.module or ''), package)
            found |= {(module, alias.name) for alias in node.names}
        elif isinstance(node, ast.Import):
            found |= {(alias.name, '*') for alias in node.names}
    return {(module, name) for module, name in found if module == 'app' or module.startswith('app.')}


def social_responses():
    """(route, status, schema) for every response of every /api/social route."""
    spec = app.openapi()
    for route, methods in spec['paths'].items():
        if not (route.startswith('/api/social') or route == '/api/threads/pulse'
                or route in ('/api/trades', '/api/loans', '/api/trades/{trade_id}',
                             '/api/trades/{trade_id}/withdraw', '/api/trades/{trade_id}/decline',
                             '/api/trades/{trade_id}/cancel')
                or re.fullmatch(r'/api/(trades|loans)/\{thread_id\}(?:/(timeline|messages|read))?', route)):
            continue
        for method, operation in methods.items():
            for status, response in operation.get('responses', {}).items():
                for media in (response.get('content') or {}).values():
                    yield f'{method.upper()} {route}', status, media.get('schema') or {}


def test_no_social_response_has_a_location_or_deck_field():
    components = app.openapi()['components']['schemas']
    found = {f'{route} {status}: {field}' for route, status, schema in social_responses()
             for field in refused(schema, components)}
    assert found == set()


def test_every_social_route_answers_success_with_a_schema_the_walk_reads():
    components = app.openapi()['components']['schemas']
    routes = {}
    for route, status, schema in social_responses():
        if status.startswith('2'):
            routes[route] = list(fields(schema, components))
    # A route without a response model would have an empty schema and pass the walk without being read.
    assert routes and all(routes.values()), [route for route, found in routes.items() if not found]
    # The Friend reads are among them.
    assert 'GET /api/social/collections/{handle}' in routes
    for route in ('GET /api/social/collections/{handle}', 'GET /api/social/want-list-matches',
                  'GET /api/social/card-matches'):
        assert any(field == 'in_deck' for _, field, _ in routes[route]), route
    # A Friend's Trade List (trading #269): cards and their copies, read by the walk like every other route.
    trade_list = {field for _, field, _ in routes['GET /api/social/trade-lists/{handle}']}
    assert {'copies', 'descriptor', 'next_page'} <= trade_list, trade_list
    # Discovery and Ask to trade (trading #276): matched cards with their counts, read by the walk like the rest.
    for route in ('GET /api/social/trade-matches', 'GET /api/social/trade-matches/{collector_id}'):
        matched = {field for _, field, _ in routes[route]}
        assert {'you_get', 'you_give', 'copies', 'need', 'want_list_need', 'origin', 'accepts_as', 'descriptor',
                'open_to_cash_offers', 'more_you_get'} <= matched, (route, matched)
    offers = {field for _, field, _ in routes['GET /api/social/trade-card-matches']}
    assert {'offers', 'copies', 'descriptor', 'display_name'} <= offers, offers
    # Thread lists carry summaries; details and steps carry the shared offer facts.
    trade_list = {field for _, field, _ in routes['GET /api/trades']}
    assert {'summary', 'you_are', 'other', 'you_give', 'you_get', 'copies', 'needs_you'} <= trade_list
    for route in ('GET /api/trades/{trade_id}',
                  'POST /api/trades/{trade_id}/withdraw', 'POST /api/trades/{trade_id}/decline',
                  'POST /api/trades/{trade_id}/cancel'):
        trade = {field for _, field, _ in routes[route]}
        assert {'you_give', 'you_get', 'other', 'copies', 'descriptor', 'open_to_cash_offers',
                'thread_id', 'offer_id'} <= trade, (route, trade)
    # Open to cash offers (trading #277): one setting, read and set by value.
    for route in ('GET /api/social/trade-settings', 'PUT /api/social/trade-settings'):
        assert {field for _, field, _ in routes[route]} == {'open_to_cash_offers'}, route
    # Open discovery (trading #297): the caller's own setting, the one response that carries a zip.
    for route in ('GET /api/social/discovery', 'PUT /api/social/discovery'):
        assert {field for _, field, _ in routes[route]} == {
            'status', 'zip', 'radius_mi', 'zip_changes_left', 'visible_beyond_friends'}, route
    # Item threads replace the Conversation routes and their identity namespace.
    assert not any('/api/social/conversations' in route for route in routes)
    assert {field for _, field, _ in routes['GET /api/threads/pulse']} == {
        'trades', 'loans', 'needs_you', 'waiting', 'unread', 'watermark'}
    schemas = components
    assert set(schemas['ThreadParty']['properties']) == {'trader_id', 'display_name', 'friend', 'available'}
    assert {'you_are', 'summary', 'section', 'waiting', 'unread'} <= set(schemas['ThreadItem']['properties'])
    assert set(schemas['OfferSummary']['properties']) == {'cards', 'you_give', 'you_get', 'cash'}
    assert set(schemas['Message']['properties']) == {'id', 'from', 'body', 'at'}
    assert set(schemas['ReportResult']['properties']) == {'reported'}
    for kind in ('trades', 'loans'):
        assert {'summary', 'cards', 'copies', 'edition_id', 'payer'} <= {
            field for _, field, _ in routes[f'GET /api/{kind}']}
        reached = {field for _, field, _ in routes[f'GET /api/{kind}/{{thread_id}}/timeline']}
        assert {'you_are', 'event', 'message', 'data', 'giver', 'edition_id'} <= reached
        assert f'POST /api/{kind}/{{thread_id}}/messages' in routes
        assert f'POST /api/{kind}/{{thread_id}}/read' in routes
    # The trader reads (trading #299): a stranger's header, Trade List and match row, with exactly these fields.
    assert set(schemas['TraderView']['properties']) == {
        'trader_id', 'display_name', 'friend', 'band', 'completed_trades', 'open_to_cash_offers', 'status',
        'conversation_id', 'add_friend'}
    assert set(schemas['TraderTradeList']['properties']) == {
        'trader_id', 'display_name', 'band', 'completed_trades', 'cards', 'next_page'}
    assert set(schemas['TraderMatchRow']['properties']) == {
        'trader_id', 'display_name', 'band', 'completed_trades', 'open_to_cash_offers', 'match', 'you_get',
        'you_give', 'more_you_get', 'more_you_give', 'you_get_groups', 'you_give_groups'}
    assert 'trader_id' in schemas['TradeMatchRow']['properties']
    assert 'trader_id' in schemas['FriendTradeList']['properties']
    for route in ('GET /api/social/traders/{trader_id}', 'GET /api/social/traders/{trader_id}/trade-list',
                  'GET /api/social/traders/{trader_id}/matches'):
        assert route in routes, route


def test_near_you_and_card_search_answer_exactly_these_fields():
    components = app.openapi()['components']['schemas']
    routes = {}
    for route, status, schema in social_responses():
        if status.startswith('2'):
            routes[route] = {field for _, field, _ in fields(schema, components)}
    assert set(components['NearbyMatchRow']['properties']) == {
        'trader_id', 'display_name', 'band', 'completed_trades', 'open_to_cash_offers', 'match', 'you_get', 'you_give',
        'more_you_get', 'more_you_give', 'you_get_groups', 'you_give_groups'}
    assert set(components['NearbyMatches']['properties']) == {'status', 'radius_mi', 'rows'}
    assert set(components['CardHolder']['properties']) == {
        'trader_id', 'display_name', 'friend', 'band', 'completed_trades', 'open_to_cash_offers', 'cards',
        'more_cards'}
    assert set(components['TradeCardSearch']['properties']) == {'status', 'friends', 'near'}
    assert {'you_get', 'copies', 'band', 'more_you_get'} <= routes['GET /api/social/trade-matches/near']
    assert {'cards', 'more_cards', 'friend', 'band'} <= routes['GET /api/social/trade-card-search']


def test_each_sides_own_trade_reads_and_inventory_steps_stay_outside_the_social_area():
    # Trading #272: a side's own picks name its own Locations, so its side read, Use suggested picks and Confirm swap
    # live under /api/trades (app.trade_inventory), never under /api/social, and the Trade both sides read never grows
    # a pick, a suggestion or a destination. So does the Counter (#278), which reserves the counterer's own copies.
    paths = app.openapi()['paths']
    for route, method in (('/api/trades/{trade_id}/side', 'get'),
                          ('/api/trades/{trade_id}/picks/use-suggested', 'post'),
                          ('/api/trades/{trade_id}/confirm-swap', 'post'),
                          ('/api/trades/{trade_id}/offer', 'post')):
        assert method in paths[route], route
    assert not [route for route in paths if route.startswith('/api/social') and
                ('/side' in route or 'confirm-swap' in route or 'use-suggested' in route or 'counter' in route)]
    trade_view = app.openapi()['components']['schemas']['TradeView']['properties']
    assert not {'picks', 'suggested', 'destination_id', 'deck_switches'} & set(trade_view)


def test_the_walk_finds_a_location_or_deck_field_at_any_depth():
    components = {
        'Inner': {'properties': {'spare': {'type': 'string'}, 'deckName': {'type': 'string'}}},
        'Loop': {'properties': {'next': {'$ref': '#/components/schemas/Loop'},
                                'items': {'type': 'array', 'items': {'$ref': '#/components/schemas/Inner'}}}},
    }
    schema = {'properties': {
        'cards': {'type': 'array', 'items': {'anyOf': [{'type': 'null'}, {'properties': {'deck_id': {'type': 'string'}}}]}},
        'where': {'type': 'object', 'additionalProperties': {'properties': {'location_name': {'type': 'string'}}}},
        'loop': {'$ref': '#/components/schemas/Loop'},
        'in_deck': {'type': 'integer'},
        'spare': {'type': 'string'},
        'loc': {'type': 'array'},
    }}
    assert sorted(refused(schema, components)) == sorted([
        '.cards[items].deck_id', '.where[additionalProperties].location_name', '.where (free-form object)',
        '.loop<Loop>.items[items]<Inner>.deckName', '.in_deck must stay a string count'])
    assert words('parentLocationId') == {'parent', 'location', 'id'} and words('in_deck') == {'in', 'deck'}


def test_the_walk_refuses_the_names_and_shapes_that_slip_past_a_plain_field_check():
    components = {
        'DeckSummary': {'properties': {'id': {'type': 'string'}, 'name': {'type': 'string'}}},
        'Plain': {'properties': {'id': {'type': 'string'}}},
        'Card': {'properties': {'descriptor': {'anyOf': [{'type': 'object', 'additionalProperties': True},
                                                         {'type': 'null'}]}}},
    }

    def refusals(**properties):
        return refused({'properties': properties}, components)

    # A clean field name that points at a component named for a Deck.
    assert refusals(source={'$ref': '#/components/schemas/DeckSummary'}) == ['.source<DeckSummary> (component name)']
    assert refusals(source={'$ref': '#/components/schemas/Plain'}) == []
    # A word that only contains deck or location, and the other places a collector keeps cards.
    for name in ('decklist', 'binder_name', 'shelf', 'storage', 'locationId', 'deck_list'):
        assert refusals(**{name: {'type': 'string'}}) == [f'.{name}'], name
    assert refusals(in_deck={'type': 'string'}) == [] and refusals(spare={'type': 'string'}) == []
    # An object that says nothing of what it holds: a map without properties, or additionalProperties: true.
    assert refusals(where={'type': 'object', 'additionalProperties': {'type': 'string'}}) == ['.where (free-form object)']
    assert refusals(extra={'type': 'object', 'additionalProperties': True}) == ['.extra (free-form object)']
    assert refusals(extra={'type': 'object'}) == ['.extra (free-form object)']
    assert refusals(extra={'type': 'object', 'properties': {'a': {'type': 'string'}}, 'additionalProperties': True}) \
        == ['.extra (free-form object)']
    assert refusals(extra={'type': 'object', 'properties': {'a': {'type': 'string'}}}) == []
    # Only the named catalog fields may be free-form, nullable or not.
    assert refused({'properties': {'card': {'$ref': '#/components/schemas/Card'}}}, components) \
        == ['.card<Card>.descriptor (free-form object)']
    components['FriendCard'] = components.pop('Card')
    assert refused({'properties': {'card': {'$ref': '#/components/schemas/FriendCard'}}}, components) == []


def test_the_inventory_guard_catches_every_way_to_read_an_inventory_table():
    def caught(sql: str) -> bool:
        return inventory_reads(f'READ = {sql!r}\n')

    for sql in ('SELECT 1 FROM holding h', 'SELECT 1 FROM public.holding h', 'SELECT 1 FROM "holding"',
                'SELECT 1 FROM "public"."holding"', 'SELECT 1 FROM friend f, holding h', 'SELECT 1 FROM ONLY holding',
                'SELECT 1 FROM friend f JOIN deck_list_line l ON true', 'select 1 from Location', 'FROM borrowed_holding',
                'SELECT quantity FROM trade_want w', 'SELECT 1 FROM friend f JOIN trade_accept a ON true'):
        assert caught(sql), sql
    assert inventory_reads("sql = f'SELECT 1 FROM friend f JOIN {schema}.x x ON true JOIN public.location l ON true'")
    assert inventory_reads("sql = f'SELECT 1 FROM friend f, {extra} JOIN holding h ON true'")
    assert inventory_reads("sql = 'SELECT 1 ' 'FROM holding'")
    assert inventory_reads('rows = hidden_locations(conn, owners)') and inventory_reads('ids = hidden_location_ids(x)')
    # The For trade and listable rules count too, in a string or in prose (trading #269).
    assert inventory_reads("SQL = 'SELECT 1 FROM for_trade_locations(ARRAY[%s]::text[]) f'\n")
    assert inventory_reads('"""Calls trade_listable (owners)."""\n') and inventory_reads('# for_trade_locations(x)\n')
    # Not a read: other tables and columns, the Friends rule, and prose in a docstring.
    for sql in ('SELECT location_id FROM friends_of(ARRAY[%s]::text[]) f', 'SELECT 1 FROM collector_profile p',
                'SELECT holding_id, deck_list_id FROM friendship', 'UPDATE x SET location = 1'):
        assert not caught(sql), sql
    assert not inventory_reads('"""Reads from holding, location and deck_list."""\ndef f():\n    """FROM holding"""\n')


def test_the_import_guard_reads_every_way_to_import_inside_the_app():
    assert app_imports('from ..decks import want_list\nfrom . import counts\nfrom .x import y\nimport json\n'
                       'from ...db import connect\nfrom app.core.social.friend_copies import READ\n'
                       'import app.core.inventory.location_tree as lt\ndef f():\n    from .hidden_locations import z',
                       'app.core.social') \
        == {('app.core.decks', 'want_list'), ('app.core.social', 'counts'), ('app.core.social.x', 'y'),
            ('app.db', 'connect'), ('app.core.social.friend_copies', 'READ'),
            ('app.core.inventory.location_tree', '*'), ('app.core.social.hidden_locations', 'z')}


def test_no_social_module_imports_a_read_of_where_a_collectors_cards_are():
    """No social module imports copy allocation, the hidden-Location rules or the choke point's statement. What each one
    may import is listed in scripts/python_architecture_rules.py (``social-allowed-imports``)."""
    from app.core.decks import copy_allocation
    from app.core.social import friend_copies, hidden_locations
    assert friend_copies.READ
    places = (copy_allocation.__name__, hidden_locations.__name__, f'{friend_copies.__name__}.READ')
    found = set()
    for folder in (SOCIAL, APP / 'games/pokemon/social'):
        paths = sorted(folder.rglob('*.py'))
        assert paths, folder
        for path in paths:
            package = '.'.join(('app', *path.parent.relative_to(APP).parts))
            imported = {f'{module}.{name}' for module, name in app_imports(path.read_text(encoding='utf-8'), package)}
            found |= {(str(path.relative_to(APP)), name) for name in imported
                      if any(f'{name}.'.startswith(f'{place}.') for place in places)}
    assert found == set()


def test_the_choke_points_statement_never_reads_borrowed_holdings():
    from app.core.social import friend_copies
    assert 'borrowed_holding' not in friend_copies.READ


def test_the_trade_statement_never_reads_borrowed_holdings():
    from app.core.social import friend_copies
    assert 'borrowed_holding' not in friend_copies.TRADE_READ


def test_the_several_owners_guard_catches_a_filter_on_a_list_of_owners():
    for sql in ('SELECT 1 FROM holding h WHERE h.owner_id = ANY(%s)',
                'SELECT 1 FROM public.location l WHERE owner_id=any (%s)',
                'SELECT 1 FROM friend f JOIN deck_list_line l ON true WHERE l.owner_id = ANY(%s::text[])',
                'SELECT 1 FROM borrowed_holding b WHERE b.borrower_id = ANY(%s)'):
        assert several_owners_reads(f'SQL = {sql!r}\n'), sql
    assert several_owners_reads("sql = f'SELECT 1 FROM holding h WHERE h.owner_id = ANY({owners})'\n")
    # One owner, a filter on something else, a table that isn't inventory, or prose in a docstring: not a read of
    # several collectors' inventory.
    for sql in ('SELECT 1 FROM holding h WHERE h.owner_id = %s', 'SELECT 1 FROM holding h WHERE h.edition_id = ANY(%s)',
                'SELECT 1 FROM reserved_copies(%s::text[], NULL) r WHERE r.owner_id = ANY(%s)'):
        assert not several_owners_reads(f'SQL = {sql!r}\n'), sql
    assert not several_owners_reads('def f():\n    """FROM holding WHERE owner_id = ANY(%s)"""\n    return 1\n')


def test_only_counts_and_the_choke_point_call_reserving_picks():
    found = callers(RESERVING_PICKS_CALL)
    assert 'core/social/counts.py' in found and found <= RESERVING_PICKS_CALLERS, found
    # counts reads it for one owner only; several owners' picks are read only by the choke point.
    calls = [text for text in string_constants((SOCIAL / 'counts.py').read_text(encoding='utf-8'))
             if RESERVING_PICKS_CALL.search(text)]
    assert calls and all(re.search(r'\breserving_picks\s*\(\s*ARRAY\[%s\]', text) for text in calls), calls


def test_only_the_trade_list_and_the_choke_point_call_the_listable_rule():
    assert callers(LISTABLE_CALL) == LISTABLE_CALLERS
    assert callers(FOR_TRADE_CALL) == FOR_TRADE_CALLERS


def test_only_the_choke_point_and_discovery_call_the_reach_rule():
    assert callers(REACH_CALL) == REACH_CALLERS


def test_the_trade_list_and_wants_statements_ask_the_reach_rule_and_the_collection_read_does_not():
    from app.core.social import friend_copies
    assert 'trade_reach(' in friend_copies.TRADE_READ
    assert 'trade_reach(' in friend_copies.WANTS_FRIENDS
    assert 'trade_reach' not in friend_copies.READ


def test_only_the_discovery_module_names_the_discovery_tables():
    assert callers(DISCOVERY_TABLE) == DISCOVERY_CALLERS


def test_the_discovery_guard_matches_sql_and_never_docstrings():
    for sql in ('SELECT 1 FROM discovery_setting d', 'JOIN public.zip_centroid z ON true',
                'UPDATE "discovery_setting" SET enabled = false', 'INSERT INTO discovery_setting (user_id)',
                'DELETE FROM open_discovery', 'SELECT 1 FROM holding h, open_discovery o',
                'DELETE FROM holding h USING discovery_setting d', 'TRUNCATE discovery_setting',
                'TRUNCATE TABLE zip_centroid', 'SELECT 1 FROM (discovery_setting)'):
        assert any(DISCOVERY_TABLE.search(text) for text in string_constants(f'SQL = {sql!r}\n')), sql
    described = 'def f():\n    """Reads FROM discovery_setting and JOIN zip_centroid."""\n    return 1\n'
    assert not any(DISCOVERY_TABLE.search(text) for text in string_constants(described))
    assert not any(DISCOVERY_TABLE.search(text) for text in string_constants("NOTE = 'discovery_setting'\n"))


def test_only_the_conversation_module_names_the_message_tables():
    found = callers(MESSAGE_TABLE)
    assert 'core/social/conversations.py' in found and found <= MESSAGE_CALLERS, found


def test_the_message_guard_matches_sql_and_never_docstrings():
    for sql in ('SELECT 1 FROM message m', 'INSERT INTO message (id) VALUES (1)', 'UPDATE conversation_member SET read_at = now()',
                'SELECT 1 FROM conversation c JOIN conversation_member m ON true', 'DELETE FROM public.message',
                'SELECT 1 FROM (message)'):
        assert any(MESSAGE_TABLE.search(text) for text in string_constants(f'SQL = {sql!r}\n')), sql
    described = 'def f():\n    """Reads FROM message and JOIN conversation_member."""\n    return 1\n'
    assert not any(MESSAGE_TABLE.search(text) for text in string_constants(described))
    for text in ("NOTE = 'message'\n", 'BODY = {"code": "X", "message": "y"}\n', "SQL = 'SELECT 1 FROM message_log'\n",
                 'FORMAT = "%(asctime)s %(name)s %(message)s"\n'):
        assert not any(MESSAGE_TABLE.search(found) for found in string_constants(text)), text


def test_the_names_triggers_fire_loan_then_trade_without_writing_the_archive():
    from app.main import connect
    with connect() as conn:
        names = [row['tgname'] for row in conn.execute(
            """SELECT tgname FROM pg_trigger WHERE tgrelid = 'collector_profile'::regclass AND NOT tgisinternal
              ORDER BY tgname COLLATE "C"
            """)]
    assert 'trade_names_follow_profile_conversations' not in names
    ours = ['collector_profile_loan_names', 'trade_names_follow_profile']
    assert [name for name in names if name in ours] == ours


def test_the_call_guards_match_string_constants_and_never_docstrings():
    called = ("SQL = 'SELECT 1 FROM reserving_picks (ARRAY[%s]::text[], %s::uuid[])'\nLISTED = f'FROM trade_listable({x})'\n"
              "MARKED = 'SELECT 1 FROM for_trade_locations(ARRAY[%s]::text[]) f'\n")
    found = string_constants(called)
    assert any(RESERVING_PICKS_CALL.search(text) for text in found)
    assert any(LISTABLE_CALL.search(text) for text in found)
    assert any(FOR_TRADE_CALL.search(text) for text in found)
    described = ('def f():\n    """Reads reserving_picks(owners), trade_listable(owners) and for_trade_locations(owners)."""\n'
                 '    return 1\n')
    assert not any(RESERVING_PICKS_CALL.search(text) or LISTABLE_CALL.search(text) or FOR_TRADE_CALL.search(text)
                   for text in string_constants(described))
    # A name without the call form is not a call.
    assert not any(RESERVING_PICKS_CALL.search(text) for text in string_constants("NOTE = 'reserving_picks'\n"))


def test_deck_switches_stay_in_the_confirmers_own_trade_reads():
    """Trading #279: the Deck switches Confirm swap offers and applies are the confirmer's own, under ``/api/trades``: the
    side read offers them, the Confirm swap answer (``ConfirmedSwap``) names the Decks they changed, and no
    ``/api/social`` route or ``TradeView`` carries either."""
    spec = app.openapi()
    schemas, paths = spec['components']['schemas'], spec['paths']
    assert 'deck_switches' in schemas['OwnTradeSide']['properties']
    answered = paths['/api/trades/{trade_id}/confirm-swap']['post']['responses']['200']['content']['application/json']
    assert answered['schema']['$ref'].endswith('/ConfirmedSwap')
    assert not {'deck_switches', 'switched_decks'} & set(schemas['TradeView']['properties'])
    for route, methods in paths.items():
        if route.startswith('/api/social'):
            for operation in methods.values():
                refs = re.findall(r'"\$ref": "[^"]*/(\w+)"', json.dumps(operation['responses']))
                assert not {'ConfirmedSwap', 'DeckSwitchOffer', 'SwitchedDeck'} & set(refs), route


# The Identity table (Stage 2 spec "Identity"): which models never carry a user id (a stranger is addressed by trader id
# only), and which never carry a trader id (the Friend models address by user id). #300 and #302 remove a name from
# ``NOT_YET`` when they add the model, so it is walked from then on.
NO_USER_ID = {'NearbyMatchRow', 'CardHolder', 'TraderView', 'TraderTradeList', 'TraderMatchRow', 'ThreadParty',
              'ThreadItem', 'OfferSummary', 'SummaryCard', 'SummaryCash', 'Timeline', 'TimelineItem', 'EventView',
              'BlockedCollector'}
NO_TRADER_ID = {'Collector', 'CollectorLookup', 'InviteCollector', 'FriendsView'}
NOT_YET = {'NearbyMatchRow', 'CardHolder'}


def reachable_properties(components: dict, name: str) -> set[str]:
    """Every property name reachable from component ``name``, following ``$ref``, ``items``, ``anyOf``, ``oneOf``,
    ``allOf``, ``additionalProperties`` and the properties' own schemas."""
    found, seen = set(), set()

    def walk(schema) -> None:
        if not isinstance(schema, dict):
            return
        if '$ref' in schema:
            target = schema['$ref'].split('/')[-1]
            if target in seen:
                return
            seen.add(target)
            walk(components[target])
            return
        for key in ('anyOf', 'oneOf', 'allOf'):
            for part in schema.get(key, ()):
                walk(part)
        walk(schema.get('items'))
        walk(schema.get('additionalProperties'))
        for field, value in schema.get('properties', {}).items():
            found.add(field)
            walk(value)

    walk({'$ref': f'#/components/schemas/{name}'})
    return found


NOT_YET -= {'NearbyMatchRow', 'CardHolder'}  # Near you and card search (#300) are built, so they are walked.


def test_the_identity_table_holds_in_the_openapi_schema():
    components = app.openapi()['components']['schemas']
    assert {name for name in NO_USER_ID | NO_TRADER_ID if name not in NOT_YET} <= set(components)
    assert not NOT_YET & set(components), 'a ticket that adds one of these models must move it out of NOT_YET'
    for name in sorted((NO_USER_ID - NOT_YET) & set(components)):
        assert 'collector_id' not in reachable_properties(components, name), name
    for name in sorted(NO_TRADER_ID):
        assert 'trader_id' not in reachable_properties(components, name), name



def thread_contract_schemas():
    import copy
    from app.core.social.threads import TradeDetail, LoanDetail
    components = copy.deepcopy(app.openapi()['components']['schemas'])
    for model in (TradeDetail, LoanDetail):
        schema = model.model_json_schema(mode='serialization')
        components.update(schema.pop('$defs', {}))
        components[model.__name__] = schema
    return components


def thread_identity_violations(root, components):
    # Friend-aware legacy round parties are the ADR's explicit mixed-identity
    # models. Only their conditional Friend fields may carry account ids/Handles.
    friend_fields = {('TradeParty', 'collector_id'), ('TradeParty', 'handle'),
                     ('LoanParty', 'collector_id'), ('LoanParty', 'handle')}
    account_words = {'account', 'user', 'owner', 'collector', 'proposer', 'recipient', 'lender', 'borrower', 'member'}
    return {(owner, name) for kind, _, name, _, owner in nodes(root, components)
            if kind == 'field' and (words(name) == {'handle'} or ('id' in words(name) and words(name) & account_words))
            and (owner, name) not in friend_fields}


def test_thread_contract_privacy_and_identity_are_recursive_including_shared_details():
    components = thread_contract_schemas()
    models = {'ThreadItem', 'OfferSummary', 'TradeDetail', 'LoanDetail', 'Timeline', 'TimelineItem', 'EventView'}
    for model in models:
        root = {'$ref': '#/components/schemas/' + model}
        assert not refused(root, components), (model, refused(root, components))
        forbidden = thread_identity_violations(root, components)
        assert not forbidden, (model, forbidden)
    # The event payload has a closed, recursively walked schema, not a map hole.
    assert components['_EventData']['additionalProperties'] is False
    assert {'edition_id', 'giver', 'from_qty', 'to_qty', 'cents', 'payer', 'quantity'} <= reachable_properties(
        components, 'EventView')


def test_thread_contract_walk_rejects_private_fields_in_nested_summary_event_and_detail():
    import copy
    for owner, field in (('SummaryCard', 'location_id'), ('_Quantity', 'deck_id'), ('TradeParty', 'storage_leaf')):
        components = copy.deepcopy(thread_contract_schemas())
        components[owner]['properties'][field] = {'type': 'string'}
        root = 'TradeDetail' if owner == 'TradeParty' else 'ThreadItem'
        assert refused({'$ref': '#/components/schemas/' + root}, components), (owner, field)
    for owner, field, root in (('SummaryCard', 'userId', 'ThreadItem'), ('_Quantity', 'account_id', 'EventView'),
                               ('LoanParty', 'owner_id', 'LoanDetail'), ('_Cash', 'handle', 'Timeline')):
        components = thread_contract_schemas()
        components[owner]['properties'][field] = {'type': 'string'}
        assert thread_identity_violations({'$ref': '#/components/schemas/' + root}, components) == {(owner, field)}


def test_the_property_walk_follows_every_way_a_schema_can_nest():
    components = {
        'A': {'properties': {'a': {'items': {'$ref': '#/components/schemas/B'}}}},
        'B': {'properties': {'b': {'anyOf': [{'$ref': '#/components/schemas/C'}, {'type': 'null'}]}}},
        'C': {'properties': {'c': {'additionalProperties': {'allOf': [{'$ref': '#/components/schemas/A'}]}},
                             'd': {'oneOf': [{'properties': {'deep': {}}}]}}}}
    assert reachable_properties(components, 'A') == {'a', 'b', 'c', 'd', 'deep'}


def test_add_as_friend_answers_only_the_relation():
    components = app.openapi()['components']['schemas']
    routes = {}
    for route, status, schema in social_responses():
        if status.startswith('2'):
            routes[route] = {field for _, field, _ in fields(schema, components)}
    for route in ('POST /api/social/trades/{trade_id}/add-friend', 'POST /api/social/trades/{trade_id}/add-friend/withdraw'):
        assert routes[route] == {'relation'}, route
