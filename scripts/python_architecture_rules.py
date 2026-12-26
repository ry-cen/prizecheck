"""Architecture pins for api/app, as data for scripts/check_python_boundaries.py (ADR-free layout facts that tests used to
assert by file name). Names, patterns and exact lists only; the engine is in the checker. Modules are dotted names
(app.core.social.friends); the one repository-path rule is import-aliases-tsv-readers.

A rule's list is exact where it says importers, readers or modules: a module missing from it fails, and so does one that
is not there. tcgcsv-host and several-owners-readers are subsets. Caller rules declare exact or subset matching explicitly,
with required callers for the subsets. No rule has an allow-list escape: a package that
moves a module renames its entry here and lists the change in its PR. Adding a module or a name to a list is a change of
expectation and needs the owner.
"""
import re

# Every package directory named `social` under api/app must be listed here (rule social-area-complete); the social area
# is every module under one of these packages.
SOCIAL_PACKAGES = ['app.core.social', 'app.games.pokemon.social']

# --- Helpers' patterns, copied unchanged from api/tests/test_social_contract.py --------------------------------------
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
# The six remaining caller scans, copied unchanged from test_social_contract.py. Match string constants and f-string
# pieces, never docstrings; a bare name in a message is fine, but a matching SQL/call form in any message still counts.
RESERVING_PICKS_CALL = re.compile(r'\breserving_picks\s*\(')
DISCOVERY_TABLE = re.compile(
    r'(?:\bFROM|\bJOIN|\bUPDATE|\bINTO|\bUSING|\bTRUNCATE(?:\s+TABLE)?|\bLATERAL|,|\()\s*(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?'
    r'(?:discovery_setting|zip_centroid|open_discovery)"?\b', re.IGNORECASE)
REACH_CALL = re.compile(r'\b(?:trade_reach|nearby_collectors)\s*\(')
MESSAGE_TABLE = re.compile(
    r'(?:\bFROM|\bJOIN|\bUPDATE|\bINTO|\bUSING|\bTRUNCATE(?:\s+TABLE)?|\bLATERAL|,|(?<!%)\()\s*(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?'
    r'(?:message|conversation_member)"?\b', re.IGNORECASE)
LISTABLE_CALL = re.compile(r'\btrade_listable\s*\(')
FOR_TRADE_CALL = re.compile(r'\bfor_trade_locations\s*\(')
# A read of several collectors' inventory in one statement (ADR 0015): a string constant that reads an inventory table
# and filters on a list of owners or borrowers. Only the choke point may write one. Owner and admin aggregate reads in
# another form are exempt by the ADR, and review catches the forms this misses (IN lists, joins, split constants).
SEVERAL_OWNERS_TABLE = re.compile(
    r'(?:\bFROM|\bJOIN|,)\s+(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?(?:holding|deck_list_line|location|borrowed_holding)"?\b',
    re.IGNORECASE)
SEVERAL_OWNERS_FILTER = re.compile(r'\b(?:owner_id|borrower_id)\s*=\s*ANY\s*\(', re.IGNORECASE)

# What each social module may import from inside the app, as (module, name), both absolute. A new import of the Want List,
# copy allocation, the Location readers, hidden_locations or friend_copies.READ fails (rule social-allowed-imports) until
# someone justifies it by adding it.
ALLOWED_IMPORTS = {
    'app.core.social': set(),
    'app.core.social.counts': set(),
    'app.core.social.hidden_locations': set(),
    'app.core.social.name_rules': set(),
    # The owner facts the Loan and Trade steps share: the inventory revision, the command start (replay, hourly count).
    # Pure owner/key receipt presence; no inventory or hidden-Location access.
    'app.core.social.owners': {('app.core.inventory.location_tree', 'replay'), ('app.core.inventory.location_tree', 'replay_with_presence')},
    # The choke point counts each Friend's wants with the pure allocation over rows it reads itself (trading #276).
    'app.core.social.friend_copies': {('app.core.social', 'counts'), ('app.core.inventory', 'allocation'), ('app.core.inventory.allocation', 'allocate_rows'),
                                ('app.core.inventory.allocation', 'AllocationRows')},
    # Friends' cards (#801 wave A8). The game passes in the Editions that match, so this module has no Want List capture.
    # On 2026-12-10 the owner approved this entry, the next two and app.games.pokemon.social as a social package.
    'app.core.social.friend_reads': {
        ('app.core.trading.card_accepts', 'accepts'), ('app.core.trading.trade_wants', 'own_rules'),
        ('app.core.social', 'name_rules'), ('app.db', 'connect'),
        # Only the error helper of the Location readers; the catalog's card facts and card order show the cards.
        ('app.core.inventory.location_tree', 'error'),
        # sort_facts reads the Catalog only, as card_facts does.
        ('app.core.catalog.card_facts', 'Card'), ('app.core.catalog.card_facts', 'card_facts'),
        ('app.core.catalog.card_facts', 'sort_facts'),
        ('app.core.social.friend_copies', 'friend_copies')},
    # Pokémon's routes over it: the viewer's own Want List capture drives the wanted cards and Reprint Groups widen them.
    # Friends' copies come only through core's functions, never from friend_copies or friends_of here.
    'app.games.pokemon.social.friend_reads': {
        ('app.core.social.friend_reads', 'CardMatches'), ('app.core.social.friend_reads', 'FriendCollection'),
        ('app.core.social.friend_reads', 'WantListMatches'), ('app.core.social.friend_reads', 'friend_by_handle'),
        ('app.core.social.friend_reads', 'friend_collection_page'), ('app.core.social.friend_reads', 'matches'),
        ('app.core.social.friend_reads', 'want_list_friends'),
        ('app.db', 'connect'), ('app.identity', 'verified_user'),
        ('app.games.pokemon.decks.want_list_capture', 'capture_want_list')},
    # A Friend's Trade List (trading #269): the Friend by Handle and the card facts as a Friend's Collection reads them,
    # and their listable copies from the choke point. Discovery and Ask to trade (trading #276): the viewer's own wants
    # (the Want List's capture, their Trade Wants and their Will accept choices) and Trade List from the inventory
    # modules, the Friends' copies and wants from the choke point, the catalog's Will accept expansion, and the one
    # definition of "are Friends", a set of account ids.
    'app.core.social.trade_matches': {
        ('app.core.social', 'name_rules'), ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.core.inventory.location_tree', 'error'),
        ('app.core.social.friend_copies', 'friend_trade_copies'), ('app.core.social.friend_reads', 'FRIEND_BY_HANDLE'),
        ('app.core.social.friend_reads', 'PAGE_IDENTITIES'), ('app.core.catalog.card_facts', 'card_facts'), ('app.core.social.friend_reads', 'search_key'),
        ('app.core.trading.trade_list', 'own_trade_copies'), ('app.core.trading.trade_wants', 'own_wants'), ('app.core.trading.trade_wants', 'own_rules'),
        # The viewer's own Want List capture, on the database and root Unsorted rule of the game serving the route.
        ('app.core.decks.want_list', 'capture_want_list'), ('app.core.decks.needs', 'allocation_needs'),
        ('app.core.game_runtime', 'GameRuntime'), ('app.core.game_runtime', 'game_runtime'),
        ('app.core.social.friend_copies', 'friend_wants'), ('app.core.trading.card_accepts', 'accepts'),
        # WP3b, owner-approved: own needs by Edition stays under one viewer lock, using the existing Want List fold.
        ('app.core.decks.edition_needs', 'edition_needs'), ('app.core.social.owners', 'ensure_owner'), ('app.core.social.owners', 'lock_owners'),
        ('app.core.social.friends', 'friend_ids'),
        # Each Friend's completed-Trade count on their row and Trade List (trading #298), one read for all of them.
        ('app.core.social.trades', 'completed_trades'),
        # Near you and card search (trading #300): the nearby candidates and the viewer's status and radius from the
        # discovery module's one definition, and the band order.
        ('app.core.social.discovery', 'BANDS'), ('app.core.social.discovery', 'DiscoveryStatus'), ('app.core.social.discovery', 'Radius'),
        ('app.core.social.discovery', 'nearby'), ('app.core.social.discovery', 'search_setting'),
        # The trader reads (trading #299) ask the reach rule after resolving the trader id, and take the header's
        # status, band and count from the conversations' one definition (``standings``) and the pair's conversation
        # (``pair_row``).
        ('app.core.social.conversations', 'pair_row'), ('app.core.social.conversations', 'standings'), ('app.core.social.discovery', 'Band'),
        ('app.core.social.discovery', 'reach_one'), ('app.core.social.discovery', 'trader_user'),
        # The trader header's add_friend (trading #304) comes from the Friend code's one definition.
        ('app.core.social.friends', 'add_friend_state')},
    'app.core.social.friends': {
        ('app.core.social', 'name_rules'), ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.core.publications.publish', 'TOKEN'),
        ('app.core.inventory.location_tree', 'error'), ('app.core.inventory.location_tree', 'replay'), ('app.core.social.owners', 'ensure_owner'),
        ('app.core.social.owners', 'lock_owners'), ('app.core.social.profile', 'token_hash'),
        # Ending a friendship cancels the pair's Loans nobody has confirmed a handover for (#260), then their Trades
        # nobody has confirmed the swap for (trading #274), inside the command that already locked both owners; the
        # Loan and Trade rows are written in app.core.social.loans and app.core.social.trades, never here.
        ('app.core.social.loans', 'end_loans_between'), ('app.core.social.trades', 'end_trades_between'),
        # Block for strangers (trading #302): the trader routes resolve a trader id, and a Block or Unblock moves the
        # pair's conversation watermark.
        ('app.core.social.conversations', 'pair_changed'), ('app.core.social.discovery', 'trader_user'),
        # Add as Friend (trading #304): the Trade by id through the Trades' own statement, the one suspension check and
        # the reach rule, checked before the Friend command and again under its locks.
        ('app.core.social.discovery', 'reach_one'), ('app.core.social.discovery', 'require_not_suspended'), ('app.core.social.trades', 'TRADES')},
    # Reports and the owner queue (trading #303): the Friend command and its Block, the reach rule, trader ids and the
    # discovery helpers from their one definitions, the conversation lookup, cursors and text rule, the Trades' end and
    # counterparties, and card facts for the snapshot.
    'app.core.social.reports': {
        ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.identity', 'require_owner'),
        ('app.core.inventory.location_tree', 'error'), ('app.core.inventory.location_tree', 'replay'), ('app.core.social.owners', 'lock_owners'),
        ('app.core.social.friends', '_command'), ('app.core.social.friends', 'command_payload'), ('app.core.social.friends', 'place_block'),
        ('app.core.social.discovery', 'reach_one'), ('app.core.social.discovery', 'trader_user'), ('app.core.social.discovery', 'lock_discovery'),
        ('app.core.social.discovery', 'switch_off'), ('app.core.social.discovery', 'remove_from_discovery'), ('app.core.social.discovery', 'restore_discovery'),
        ('app.core.social.discovery', 'account_state'),
        ('app.core.social.conversations', 'normalize_text'), ('app.core.social.conversations', 'pair_row'), ('app.core.social.conversations', 'account_changed'),
        ('app.core.social.conversations', 'encode_cursor'), ('app.core.social.conversations', 'decode_cursor'),
        ('app.core.social.trades', 'end_trades_between'), ('app.core.social.trades', 'unconfirmed_partners'),
        ('app.core.social.loans', 'end_loans_between'),
        ('app.core.social.loans', 'UNCONFIRMED_HANDOVER'),
        ('app.core.catalog.card_facts', 'card_facts')},
    # The Loans both sides read and the steps that change no inventory (#252). Card facts are catalog facts; the owner
    # lock and the command plumbing are the Friend commands'. Steps that touch a collector's own inventory are in
    # app.core.loans.loan_inventory, outside this area.
    'app.core.social.loans': {
        # The borrower's own count of written-off copies awaiting their keep-or-remove choice (#257): a count per Loan,
        # read for the reader's Loans as borrower only, never a Location; the read stays in app.core.inventory.borrowed_copies.
        ('app.core.inventory.borrowed_copies', 'awaiting_choice'),
        # Which of the reader's Loans as lender have a reserved pick out of date, so Needs you and the inbox list them
        # (#259): a set of Loan ids from the lender's own Holdings, never a Location; the read stays in app.core.loans.loan_picks.
        ('app.core.loans.loan_picks', 'stale_pick_loans'),
        ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.core.inventory.location_tree', 'error'),
        ('app.core.inventory.location_tree', 'record_response'), ('app.core.catalog.card_facts', 'card_facts'), ('app.core.social.owners', 'NOW'),
        ('app.core.social.owners', 'advance_revision'), ('app.core.social.owners', 'begin_owner_command'), ('app.core.social.owners', 'lock_owners'),
        # Whether the lender is still the reader's Friend, so Edit and resend is offered only then (owner's decision,
        # 2026-10-16): the one definition of "are Friends", a set of account ids, never anything of their inventory.
        ('app.core.social.friends', 'friend_ids')},
    # The inbox (#259): the reader's own Loans through the Loans' one definition of what waits on them, and the updates
    # stored for them. Nothing of another collector's inventory.
    'app.core.social.inbox': {
        ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.core.social.loans', 'LOANS'), ('app.core.social.loans', 'LoanView'),
        ('app.core.social.loans', 'loan_facts'), ('app.core.social.loans', 'loan_views'), ('app.core.social.loans', 'role_of'),
        # The nudge's 14 days, so a nudge's update says when it began to apply (owner's decision, 2026-10-16).
        ('app.core.social.loans', 'NUDGE_DAYS'),
        # The reader's own Trades through the Trades' one definition of what waits on them, and since when (trading
        # #273): the Trade view both sides read, never a pick or a Location.
        ('app.core.social.trades', 'TRADES'), ('app.core.social.trades', 'TradeView'), ('app.core.social.trades', 'trade_facts'), ('app.core.social.trades', 'trade_views'),
        ('app.core.social.trades', 'waiting_trade_step'), ('app.core.social.trades', 'trade_waiting_since')},
    # Trade Proposals and Trades both sides read (trading #270), as the Loans read theirs: card facts, the owner lock and
    # the Loans' revision helper. Steps that touch a collector's own inventory are in app.games.pokemon.trading.trade_inventory. Which of the
    # reader's Trades have a pick out of date, so Needs you and the inbox list them (``trade_picks.stale_pick_trades``,
    # #273): a set of Trade ids from the reader's own Holdings, never a Location; the read stays in app.core.trading.trade_picks. The
    # Friends set is allowed ahead of Counter (#278), as the resolution lists it; ending a friendship's Trades (#274)
    # needs none. ``friend_ids`` must be imported inside the function that uses it, as in core/social/loans.py, because
    # app.core.social.friends imports this module (``end_trades_between``).
    'app.core.social.trades': {
        ('app.core.trading.trade_picks', 'stale_pick_trades'), ('app.db', 'connect'), ('app.identity', 'verified_user'),
        ('app.core.inventory.location_tree', 'error'), ('app.core.inventory.location_tree', 'record_response'), ('app.core.catalog.card_facts', 'card_facts'),
        ('app.core.social.owners', 'ensure_owner'), ('app.core.social.owners', 'lock_owners'), ('app.core.social.owners', 'advance_revision'), ('app.core.social.owners', 'NOW'),
        ('app.core.social.owners', 'begin_owner_command'),
        ('app.core.social.friends', 'friend_ids'),
        # The other side's availability on a Trade (``TradeParty``, trading #299): one call to the reach rule for all the
        # rows' other sides, never a query of its own.
        ('app.core.social.discovery', 'reach')},
    # Conversations and messages (trading #298): the pair's Trades as cards through the Trades' own views and their one
    # definition of what waits on the reader, the Friends set (imported inside the functions that use it, because
    # app.core.social.friends imports app.core.social.trades), and the completed-Trade count. Nothing of another collector's
    # inventory.
    'app.core.social.conversations': {
        ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.core.inventory.location_tree', 'error'),
        ('app.core.social.owners', 'ensure_owner'), ('app.core.social.owners', 'lock_owners'), ('app.core.social.friends', 'friend_ids'),
        ('app.core.social.trades', 'TRADES'), ('app.core.social.trades', 'TradeView'), ('app.core.social.trades', 'trade_facts'), ('app.core.social.trades', 'trade_views'),
        ('app.core.social.trades', 'waiting_trade_step'), ('app.core.social.trades', 'completed_trades'),
        # The reach rule (trading #299): the party's band and the open-or-not check of a conversation come from its one
        # definition, and the one suspension check is ``require_not_suspended``.
        ('app.core.social.discovery', 'Band'), ('app.core.social.discovery', 'reach'), ('app.core.social.discovery', 'reach_one'),
        ('app.core.social.discovery', 'require_not_suspended')},
    'app.core.social.discovery': {
        ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.core.inventory.location_tree', 'error'),
        ('app.core.social.owners', 'ensure_owner'), ('app.core.social.owners', 'lock_owners')},
    'app.core.social.profile': {
        ('app.core.social', 'name_rules'), ('app.db', 'connect'), ('app.identity', 'verified_user'),
        ('app.core.inventory.location_tree', 'error'), ('app.core.inventory.location_tree', 'owner_and_rows'), ('app.core.inventory.location_tree', 'replay'),
        ('app.core.publications.public_projection', 'ProjectionUnavailable'), ('app.core.publications.public_records', 'MAX_BATCH'),
        ('app.core.publications.public_records', 'invite_key'), ('app.core.publications.public_records', 'public_record_store'),
        ('app.core.publications.publish', 'PUBLIC_HEADERS'), ('app.core.publications.publish', 'TOKEN')},
}

# #478: shared thread contracts; allow the step and closure packages to adopt them
# independently. These are permitted edges, not required imports.
THREAD_EXPORTS = {'touch_threads', 'ThreadTouch', 'write_event', 'ThreadItem', 'ThreadParty',
                  'TradeDetail', 'LoanDetail', 'TimelineItem', 'EventView', 'Pulse',
                  'needs_you_rows', 'thread_items', 'member_thread', 'thread_party',
                  'count_new_contact', 'new_contact_lock'}
for _caller in ('trades', 'loans', 'friends', 'reports'):
    ALLOWED_IMPORTS['app.core.social.' + _caller].update(
        ('app.core.social.threads', name) for name in THREAD_EXPORTS)
ALLOWED_IMPORTS['app.core.social.threads'] = {
    ('app.core.catalog.card_facts', 'card_facts'),
    ('app.db', 'connect'), ('app.identity', 'verified_user'), ('app.core.inventory.location_tree', 'error'),
    ('app.core.social.owners', 'lock_owners'), ('app.core.social.discovery', 'reach_one'),
    ('app.core.social.discovery', 'reach'), ('app.core.social.discovery', 'count_new_contact'),
    ('app.core.social.discovery', 'new_contact_lock'),
    ('app.core.social.discovery', 'require_not_suspended'), ('app.core.social.friends', 'friend_ids'),
    ('app.core.social.trades', 'TradeView'), ('app.core.social.loans', 'LoanView'),
    ('app.core.social.trades', 'trade_facts'), ('app.core.social.trades', 'waiting_trade_step'),
    ('app.core.social.loans', 'loan_facts'), ('app.core.social.loans', 'waiting_step')}
ALLOWED_IMPORTS['app.core.social.conversations'].update(
    ('app.core.social.threads', name) for name in
    ('normalize_text', 'encode_cursor', 'decode_cursor', 'count_message', 'touch_threads', 'ThreadTouch'))
ALLOWED_IMPORTS['app.core.social.reports'].update(
    ('app.core.social.threads', name) for name in ('normalize_text', 'encode_cursor', 'decode_cursor'))
for _caller in ('trades', 'loans'):
    ALLOWED_IMPORTS['app.core.social.' + _caller].update(
        ('app.core.social.discovery', name) for name in ('count_new_contact', 'new_contact_lock'))

RULES = {
    # The printed set code table is read by display and matching code, not by export (app redesign #173). The decklist
    # import (#212, #213) reads the printed code table too, to match and show a pasted line and to read its alias rules
    # (import_aliases); display and matching, not export. The Want List's Swap hint (#211) shows the owned Edition's code
    # ("PAL 254"). Copy to my Decks (#216) shows a Published Deck row's printed code on its review line
    # (import_publication). The collection import (#228, #234) reads it to match a Dragon Shield or Sorted set code and a
    # pasted decklist-style line (collection_import_matcher). The scanner's number table (#310) carries each set's printed
    # code so the phone can match an OCR'd "PAL 254" (scanner). Collection's tiles and inspector (#192) show each holding's
    # printed code (holdings, collection).
    'set-codes-importers': {
        'imported': 'app.games.pokemon.catalog.set_codes',
        'importers': {'app.games.pokemon.catalog.catalog_browse', 'app.games.pokemon.imports.collection_import_matcher', 'app.games.pokemon.imports.deck_import',
                      'app.games.pokemon.imports.import_aliases', 'app.games.pokemon.imports.import_matching', 'app.games.pokemon.imports.import_publication', 'app.games.pokemon.scanner.scanner'}},
    # test_set_codes reads the data file beside format_evaluator; this pins that layout fact.
    'format-rules-beside-evaluator': {'module': 'app.games.pokemon.formats.format_evaluator', 'file': 'format_rules/imported_sets.txt'},
    # The alias table feeds the import reviews alone: import_matching runs its step, deck_import fills the Missing cards
    # report, and Collection Import's matcher reads a pasted line's set code through it (#234).
    'import-aliases-importers': {
        'imported': 'app.games.pokemon.imports.import_aliases',
        'importers': {'app.games.pokemon.imports.collection_import_matcher', 'app.games.pokemon.imports.deck_import', 'app.games.pokemon.imports.import_matching'}},
    # Repository paths, not module names: the files under api/app and scripts that name the table's file.
    'import-aliases-tsv-readers': {
        'pattern': re.compile(r"""['"]import_aliases\.tsv['"]"""),
        'readers': {'api/app/games/pokemon/imports/import_aliases.py'}},
    # Only Pokémon's price import and Riftbound's catalog job (#923) talk to the TCGCSV host. A subset: a module may also
    # stop naming it.
    'tcgcsv-host': {'host': 'tcgcsv.com',
                    'allowed': {'app.games.pokemon.prices.price_import', 'app.games.riftbound.catalog.tcgcsv'}},
    # In the social area only friend_copies (the choke point) and hidden_locations (the rule it calls) may read inventory.
    'social-inventory-readers': {'readers': {'app.core.social.friend_copies', 'app.core.social.hidden_locations'}},
    'social-allowed-imports': {'allowed': ALLOWED_IMPORTS},
    # The one place that may ask which Friends a collector has (ADR 0014: "only code"); everything else goes through them.
    'friends-of-readers': {
        'pattern': re.compile(r'\bfriends_of\b'),
        'readers': {'app.core.social.friends', 'app.core.social.friend_copies', 'app.core.social.friend_reads'}},
    # Only the choke point may write a read of several collectors' inventory in one statement (ADR 0015). A subset.
    'several-owners-readers': {'readers': {'app.core.social.friend_copies'}},
    # Subset with counts mandatory; every matching counts string must retain the single-owner ARRAY[%s] form.
    # The original API tests stay in place until a later reviewed change removes them. A relocation updates these
    # dotted module identities, including required callers and per-caller patterns, rather than engine file paths.
    'reserving-picks-callers': {
        'pattern': RESERVING_PICKS_CALL,
        'callers': {'app.core.social.counts', 'app.core.social.friend_copies'}, 'exact': False,
        'required': {'app.core.social.counts'},
        'caller_patterns': {'app.core.social.counts': re.compile(r'\breserving_picks\s*\(\s*ARRAY\[%s\]')}},
    'discovery-callers': {
        'pattern': DISCOVERY_TABLE, 'callers': {'app.core.social.discovery'}, 'exact': True},
    'reach-callers': {
        'pattern': REACH_CALL, 'callers': {'app.core.social.friend_copies', 'app.core.social.discovery'}, 'exact': True},
    # Reports is permitted, not mandatory; conversations must still name a message/member table.
    'message-callers': {
        'pattern': MESSAGE_TABLE, 'callers': {'app.core.social.conversations', 'app.core.social.reports'}, 'exact': False,
        'required': {'app.core.social.conversations'}},
    'listable-callers': {
        'pattern': LISTABLE_CALL, 'callers': {'app.core.trading.trade_list', 'app.core.social.friend_copies'}, 'exact': True},
    'for-trade-callers': {
        'pattern': FOR_TRADE_CALL, 'callers': {'app.core.trading.trade_list'}, 'exact': True},
    # Who may import the reads of Friends' cards (#840; the owner approved today's importers on 2026-12-10). A module that
    # isn't named may not import them: Riftbound has no Friends' cards. Only an import statement or an import_module literal
    # that names the reader is seen. A re-export from a named importer, attribute access on a package, and any other dynamic
    # import still pass (#840).
    'friend-copies-importers': {
        'imported': 'app.core.social.friend_copies',
        'importers': {'app.core.loans.loan_inventory', 'app.core.social.friend_reads', 'app.core.social.trade_matches',
                      'app.games.pokemon.trading.trade_inventory'}},
    'friend-reads-importers': {
        'imported': 'app.core.social.friend_reads',
        'importers': {'app.core.social.trade_matches', 'app.games.pokemon.social.friend_reads'}},
    'trade-matches-importers': {
        'imported': 'app.core.social.trade_matches', 'importers': {'app.games.pokemon.app'}},
    # The trade steps no longer ask the Friends set: they take the ids they are given.
    'trade-steps-no-friend-ids': {'module': 'app.games.pokemon.trading.trade_inventory', 'name': 'friend_ids'},
    'social-area-complete': {'directory': 'social'},
}
