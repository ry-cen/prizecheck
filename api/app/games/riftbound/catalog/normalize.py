"""Normalise one TCGCSV group's `products` and `prices` JSON into catalog candidates (#534).

Pure: no database, no HTTP, no clock. Every source record is retained, including confirmed exclusions.
Review flags describe uncertain cases under approved policy. Persistence and generation promotion are not here.

Rules and where they come from:

* Owner-approved (2026-11-09): one Card Identity per underlying card; `(Alternate Art)` does not change the
  identity; a different name is a different identity; a same-name pair with conflicting text goes to review.
  `(Alternate Art)` groups only as a name's sole bracketed part, by the rule that conflicting or uncertain matches
  go to review.
* Owner-approved (2026-12-22, #945): rules text that differs only in square brackets, reminder text or one of the
  seller's known notes (SELLER_NOTES) is the same text. Any other difference except case, whitespace and HTML tags still
  goes to review.
* Owner-approved (2026-11-11): apparent variants with conflicting details remain unmerged for review. Normal
  and Foil require source subtypes; eligible unpriced cards get one unspecified edition. Unknown finishes are
  retained observations for review. Explicit, unambiguous Token types are excluded; incomplete scope stays in
  review. Duplicate numbers hold only affected products.
* Owner-approved (2026-12-22, #945): a card whose labels are in APPROVED_LABELS is a version of the card named before
  them. If its rules text or details don't match that card, it alone stays held. This covers Overnumbered and Signature
  without the extra condition of 2026-11-11, which asked for the plain card in the same set and every detail given.
* Owner-approved (2026-12-24, #1006): the labels in FINISH_BY_LABELS set the card's finish, whatever finish the source
  names or doesn't. The plan applies this; the finishes proposed here are the source's.
* Owner-approved (2026-12-22, #945): sealed products never appear as cards. The source gives a sealed product no card
  data at all, while everything printed as a card has some, so an empty extendedData is what marks one. A product with
  some data but no number or Card Type (`Buff // Buff`) may be a card and stays in review. Each load decides again, so a
  card listed before its data arrives loads once it has data.
* Read off real TCGCSV data (the delimiter, the literal `None`): parsing facts only.
* Still open: other delimiters, labels that aren't approved, retirement policy, review UI and schema. The lifecycle
  module supplies comparison only, not persistence.
"""
import html
import re
import unicodedata
from dataclasses import replace

from .model import (FLAG_CARD_SCOPE_PENDING, FLAG_DUPLICATE_NUMBER_PENDING, FLAG_EXTENDED_FIELD_REPEATED,
                    FLAG_FINISH_POLICY_PENDING, FLAG_IDENTITY_TEXT_CONFLICT, FLAG_MARKER_GROUPING_PENDING,
                    FLAG_MULTI_VALUE_UNPARSED, FLAG_PRICE_WITHOUT_PRODUCT, FLAG_PRINTING_DETAILS_DIFFER, CardFacts,
                    CardScope, EditionCandidate, GroupResult, IdentityCandidate, PriceObservation, PrintingCandidate,
                    PrintingKey, ReviewItem, types_within)

# Verified on categories/89 groups 24343, 24344, 24519 and 24528 (2026-11-10): Domain, Tag and Card Type all
# join several values with `;`, e.g. `Fury;Mind`, `Noxus;Dragon`, `Unit;Token`.
MULTI_VALUE_DELIMITER = ';'
# Delimiters that would make a value look multi-valued without being the one above. A value containing any is
# kept raw and flagged, never split.
OTHER_DELIMITERS = (',', '/', '|', '&', '+', '\n', '\t')
# The source writes the literal `None` for "no value" in Domain and Card Type.
NO_VALUE = 'None'

# Card details compared across the printings of one identity. Names are the source's extended field names. The list is
# a working choice for what "uncertain" covers. Rarity is left out: it belongs to each printing, and artwork versions
# are expected to differ in it.
DETAIL_FIELDS = ('Domain', 'Tag', 'Card Type', 'Energy Cost', 'Power Cost', 'Might')
# These hold several values; their order is not compared.
MULTI_VALUE_DETAILS = ('Domain', 'Tag', 'Card Type')
# Cards of these types have no cost or Might. The source writes `0` for that in some sets and leaves the field out in
# others (`Fury Rune` in groups 24344 and 24698, 2026-12-21), so both read as no value.
STATLESS_TYPES = frozenset({'Rune', 'Legend', 'Battlefield'})
STATS = ('Energy Cost', 'Power Cost', 'Might')

# Approved on 2026-11-09 under its own rule, so it isn't in APPROVED_LABELS: one that conflicts with its card holds both.
GROUPED_MARKER = 'alternate art'

# Version labels the owner has approved, in lower case. A card with one is another version of the card named before the
# label: it joins that Card Identity if its rules text and details match, and may share that card's Number. An entry holds
# every label of the name in order, so ('metal', 'best of') covers `(Metal) (Best Of)` and not `(Metal)` alone.
# Only the owner adds an entry. These are the decision of 2026-12-22 (#945), from the list in
# docs/planning/riftbound/version-labels.md. Oversized, Fist Bump Promo, 272 and 273 were on that list and not approved.
APPROVED_LABELS: frozenset[tuple[str, ...]] = frozenset({
    ('overnumbered',), ('signature',), ('ultimate',),
    ('heartsteel overnumbered',), ('heartsteel signature',), ('k/da special art card',),
    ('metal', 'prize wall'), ('metal', 'best of'), ('champion',), ('top 8',),
    ('starter',), ('launch exclusive',), ('gg ez',),
    ('t1 worlds champion player bundle',), ('t1 worlds champion signature edition bundle',),
    ('t1 worlds champion signature edition bundle', 'serial numbered'),
    # Alternate arts of the six Runes. In later sets the label repeats the card's Number.
    ('a',), ('b',),
    ('r01a',), ('r02a',), ('r03a',), ('r04a',), ('r05a',), ('r06a',),
    ('r01b',), ('r02b',), ('r03b',), ('r04b',), ('r05b',), ('r06b',),
    ('r01c',), ('r02c',), ('r03c',), ('r04c',), ('r05c',), ('r06c',),
})

# The finish of a card whose labels tell it better than the source, which has only Normal and Foil and often no price row
# for these. Each key is an entry of APPROVED_LABELS. Only the owner adds one (2026-12-24, #1006).
FINISH_BY_LABELS: dict[tuple[str, ...], str] = {
    ('metal', 'prize wall'): 'metal',
    ('metal', 'best of'): 'metal',
    ('t1 worlds champion signature edition bundle', 'serial numbered'): 'foil',
}

# Notes the seller adds to a card's rules text that are not rules, as the source writes them. The owner's decision of
# 2026-12-22 (#945) is to ignore these three when rules text is compared: the first two say which printing a Metal card is
# and its finish, and the third that a serialized card's number varies. Only the owner adds one. The source's note on
# Oversized cards is not here: that label is not approved, so those cards are held either way.
SELLER_NOTES = (
    'Disclaimer: This product page is for the Prize Wall printing of this Metal card. This card is only available as '
    'non-foil.',
    'Disclaimer: This product page is for the "Best of" printing of this Metal card. This card is only available as foil.',
    'Please Note: This card is part of a serialized printing that includes cards stamped from 1 to 2025. The number on the '
    'card you receive will vary from the number pictured in the listing unless otherwise shown in a Listing with Photo.',
)
_MARKER = re.compile(r'\s*\(([^()]*)\)\s*$')
_BRACKETED = re.compile(r'\(([^()]*)\)')

# Approved source-identified finishes. Unknown subtypes remain flagged observations, never finish proposals.
FINISH_BY_SUBTYPE = {'Normal': 'normal', 'Foil': 'foil'}

# No card costs more than two digits; anything else in a cost field is not a cost.
_COST = re.compile(r'[0-9]{1,2}')
# The Unique keyword as the source writes it. The word without brackets may be the keyword or not, so it settles nothing.
_UNIQUE = re.compile(r'\[unique\]', re.IGNORECASE)
_TAGS = re.compile(r'<[^>]*>')
_SPACE = re.compile(r'\s+')
_PARENTHESISED = re.compile(r'\([^()]*\)')
_WORD = re.compile(r'[^\W\d_]{2,}')
_COST_WORDS = frozenset('fury calm mind body chaos order rune runes energy power and or any'.split())
_SPACE_BEFORE_MARK = re.compile(r'\s+(?=[.,;:])')


class SourceResponseError(ValueError):
    """A TCGCSV response that reports failure or has no `results`: not an empty group."""


def results(payload, what):
    """The list of a TCGCSV response (`{success, errors, results}`) or a bare list."""
    if isinstance(payload, dict):
        if payload.get('success') is False or payload.get('errors'):
            raise SourceResponseError(f'{what} response reports failure: {payload.get("errors")!r}')
        if payload.get('results') is None:
            raise SourceResponseError(f'{what} response has no results')
        rows = payload['results']
    else:
        rows = payload
    if not isinstance(rows, (list, tuple)) or not all(isinstance(row, dict) for row in rows):
        raise ValueError(f'{what} is not a list of objects')
    return rows


def fold(text):
    return _SPACE.sub(' ', unicodedata.normalize('NFKC', text)).strip().casefold()


_FOLDED_NOTES = tuple(fold(note) for note in SELLER_NOTES)


def plain_text(text):
    return _SPACE.sub(' ', html.unescape(_TAGS.sub(' ', text))).strip()


def exact_rules_text(description):
    """The Description without case, whitespace and HTML tags. Until #945 this was the whole comparison, so it is what
    the evidence stored before then was made from."""
    return fold(plain_text(description or ''))


def _without_reminder(match):
    """Reminder text explains a rule in parentheses, so it has words. `(Fury)` and `(1 Fury Rune)` name a cost and stay."""
    words = _WORD.findall(match.group())
    return ' ' if len(words) > 1 and not _COST_WORDS.issuperset(words) else match.group()


def _without_seller_note(folded):
    """Folded text without the one note it starts or ends with. A note counts only word for word and set off by a space, so a
    changed, embedded or second note stays and goes to review."""
    for note in _FOLDED_NOTES:
        if folded == note:
            return ''
        if folded.startswith(note + ' '):
            return folded[len(note) + 1:]
        if folded.endswith(' ' + note):
            return folded[:-len(note) - 1]
    return folded


def rules_text(description):
    """The Description as compared for conflicts: exact_rules_text without a seller's note, square brackets and reminder
    text. It is made from that text alone, so two Descriptions that were equal before #945 are still equal. A parenthesis
    the source never opened or closed is not reminder text, so it stays and goes to review."""
    return compared_text(plain_text(description or ''))


def compared_text(plain):
    """rules_text of a Description that plain_text has read. It isn't read again: in `<2 Might or >` that would find a tag."""
    text = _PARENTHESISED.sub(_without_reminder, _without_seller_note(fold(plain))).replace('[', '').replace(']', '')
    return _SPACE_BEFORE_MARK.sub('', _SPACE.sub(' ', text)).strip()


def split_name(name):
    """(base name, marker or None, bracketed parts): a trailing parenthetical is the marker. Every bracketed part
    of the name is returned, whether or not it trails. A name that is only a parenthetical has no marker."""
    parts = tuple(part.strip() for part in _BRACKETED.findall(name))
    found = _MARKER.search(name)
    if not found or not name[:found.start()].strip():
        return name.strip(), None, parts
    return name[:found.start()].strip(), found.group(1).strip(), parts


def split_labels(name):
    """(the name before every trailing label, the labels as written). A name that is only labels has no label."""
    base, labels = name.strip(), []
    while (found := _MARKER.search(base)) and base[:found.start()].strip():
        labels.insert(0, found.group(1).strip())
        base = base[:found.start()].strip()
    return base, tuple(labels)


def approved_version(name):
    """split_labels of a name that ends in an approved set of labels, or None."""
    base, labels = split_labels(name)
    if tuple(fold(label) for label in labels) in APPROVED_LABELS and not _BRACKETED.search(base):
        return base, labels
    return None


def label_finish(name):
    """The finish the labels of a card's name set (FINISH_BY_LABELS), or None when the source's finish counts."""
    version = approved_version(name)
    return FINISH_BY_LABELS.get(tuple(fold(label) for label in version[1])) if version else None


def told_apart(drafts):
    """Whether products with one Number are versions of one card that their labels tell apart: at most one without a
    label, and an approved label, each different, on the rest."""
    return (len({fold(d['base_name']) for d in drafts}) == 1 and len({d['version'] for d in drafts}) == len(drafts)
            and all(d['version'] or d['marker'] is None for d in drafts))


def split_values(raw):
    """(values, unrecognised). Splits on MULTI_VALUE_DELIMITER only; a value with another apparent delimiter
    stays whole. A missing value and the literal `None` give no values."""
    if raw is None or raw.strip() in ('', NO_VALUE):
        return (), False
    if any(delimiter in raw for delimiter in OTHER_DELIMITERS):
        return (raw,), True
    return tuple(part.strip() for part in raw.split(MULTI_VALUE_DELIMITER) if part.strip()), False


def extended_entries(product):
    """Every extendedData entry as (name, value), in source order."""
    entries = product.get('extendedData')
    if entries is None:
        return ()
    if not isinstance(entries, (list, tuple)):
        raise ValueError(f'product {product["productId"]} has extendedData that is not a list')
    for entry in entries:
        if not (isinstance(entry, dict) and isinstance(entry.get('name'), str)
                and isinstance(entry.get('value'), (str, type(None)))):
            raise ValueError(f'product {product["productId"]} has a malformed extendedData entry')
    return tuple((entry['name'], entry.get('value')) for entry in entries)


def extended_fields(entries):
    """name -> value, the first value when a name repeats."""
    fields = {}
    for name, value in entries:
        fields.setdefault(name, value)
    return fields


def number_of(extended):
    value = extended.get('Number')
    return value if value and value.strip() else None


def scope_of(number, card_types, card_type_unparsed=False):
    return CardScope(has_number=number is not None, has_card_type=bool(card_types), card_types=card_types,
                     card_type_unparsed=card_type_unparsed,
                     looks_sealed=number is None and not card_types,
                     looks_token=any(fold(value) == 'token' for value in card_types))


def price_observation(row):
    return PriceObservation(low=row.get('lowPrice'), mid=row.get('midPrice'), high=row.get('highPrice'),
                            market=row.get('marketPrice'), direct_low=row.get('directLowPrice'))


def editions_of(rows):
    """One EditionCandidate per distinct subtype, in source order."""
    by_subtype = {}
    for row in rows:
        by_subtype.setdefault(row.get('subTypeName'), []).append(price_observation(row))
    return tuple(
        EditionCandidate(subtype=subtype, finish=FINISH_BY_SUBTYPE.get(subtype), prices=tuple(observed),
                         flags=() if subtype in FINISH_BY_SUBTYPE else (FLAG_FINISH_POLICY_PENDING,))
        for subtype, observed in by_subtype.items())


def normalise_group(products, prices=()):
    """GroupResult for one group's products and prices (either a response object or its `results` list).

    Raises ValueError for a structurally broken payload: a product without an integer productId or groupId,
    a repeated productId, or products from more than one group.
    """
    products = results(products, 'products')
    price_rows = results(prices, 'prices')
    for row in price_rows:
        if type(row.get('productId')) is not int:
            raise ValueError('a price row has no integer productId')
    ids, groups = set(), set()
    for product in products:
        if not isinstance(product.get('name', ''), str):
            raise ValueError(f'product {product.get("productId")} has a name that is not text')
        for name in ('productId', 'groupId'):
            if type(product.get(name)) is not int:
                raise ValueError(f'a product has no integer {name}')
        if product['productId'] in ids:
            raise ValueError(f'productId {product["productId"]} appears twice')
        ids.add(product['productId'])
        groups.add(product['groupId'])
    if len(groups) > 1:
        raise ValueError(f'products come from more than one group: {sorted(groups)}')
    group_id = next(iter(groups), None)

    by_product = {}
    for row in price_rows:
        by_product.setdefault(row.get('productId'), []).append(row)

    drafts = [draft(product, group_id, by_product.get(product['productId'], [])) for product in sorted(
        products, key=lambda product: product['productId'])]
    review = []
    flags = {d['key'].product_id: list(d['flags']) for d in drafts}

    def flag(product_ids, code, detail):
        for product_id in product_ids:
            if code not in flags[product_id]:
                flags[product_id].append(code)
        review.append(ReviewItem(code, tuple(product_ids), detail))

    for d in drafts:
        pid = d['key'].product_id
        for code, detail in d['pending']:
            flag([pid], code, detail)

    # Several products with one Number in this group: every one is kept and flagged.
    numbers = {}
    for d in drafts:
        if d['number'] is not None:
            numbers.setdefault(d['number'], []).append(d)
    for number, sharing in numbers.items():
        product_ids = [d['key'].product_id for d in sharing]
        if len(product_ids) > 1 and not told_apart(sharing):
            flag(product_ids, FLAG_DUPLICATE_NUMBER_PENDING, f'Number {number} is on {len(product_ids)} products')

    # A version with an approved label that conflicts with a card without one is held alone, so approving a label never
    # puts a loaded card on hold.
    apart = set()
    for d in drafts:
        without = [o for o in drafts if not o['version'] and not o['scope'].exclusion
                   and fold(o['base_name']) == fold(d['base_name'])
                   and not set(flags[o['key'].product_id]) & {FLAG_CARD_SCOPE_PENDING, FLAG_MARKER_GROUPING_PENDING}]
        if not d['version'] or d['scope'].exclusion or not without:
            continue
        pid = d['key'].product_id
        if differing := differing_details([d, *without]):
            apart.add(pid)
            flag([pid], FLAG_PRINTING_DETAILS_DIFFER,
                 f'{d["name"]!r} differs from the card without the label on ' + ', '.join(differing))
        if any(o['rules_text'] != d['rules_text'] for o in without):
            apart.add(pid)
            flag([pid], FLAG_IDENTITY_TEXT_CONFLICT,
                 f'{d["name"]!r} and the card without the label disagree on rules text')

    # Any other detail conflict holds every card of the apparent identity.
    detail_groups = {}
    for d in drafts:
        pid = d['key'].product_id
        if (not d['scope'].exclusion and pid not in apart
                and not set(flags[pid]) & {FLAG_CARD_SCOPE_PENDING, FLAG_MARKER_GROUPING_PENDING,
                                           FLAG_EXTENDED_FIELD_REPEATED}):
            detail_groups.setdefault(fold(d['base_name']), []).append(d)
    for members in detail_groups.values():
        differing = differing_details(members)
        if differing:
            product_ids = [d['key'].product_id for d in members]
            flag(product_ids, FLAG_PRINTING_DETAILS_DIFFER,
                 f'{members[0]["base_name"]!r}: the printings differ on ' + ', '.join(differing))
            if len({d['rules_text'] for d in members}) > 1:
                flag(product_ids, FLAG_IDENTITY_TEXT_CONFLICT,
                     f'{members[0]["base_name"]!r}: the products disagree on rules text')

    # Card Identity: proposed only for a product with no open question about its scope or marker.
    candidates = {}
    for d in drafts:
        pid = d['key'].product_id
        if not d['scope'].exclusion and pid not in apart and not (set(flags[pid]) & {FLAG_CARD_SCOPE_PENDING, FLAG_MARKER_GROUPING_PENDING,
                                   FLAG_EXTENDED_FIELD_REPEATED, FLAG_PRINTING_DETAILS_DIFFER}):
            candidates.setdefault(fold(d['base_name']), []).append(d)
    identities, identity_of = [], {}
    for identity_key, members in candidates.items():
        if len({d['rules_text'] for d in members}) > 1:
            product_ids = [d['key'].product_id for d in members]
            flag(product_ids, FLAG_IDENTITY_TEXT_CONFLICT,
                 f'{members[0]["base_name"]!r}: the products disagree on rules text')
            continue
        unmarked = [d for d in members if d['marker'] is None]
        identities.append(IdentityCandidate(identity_key, (unmarked or members)[0]['base_name'],
                                            tuple(d['key'] for d in members)))
        identity_of.update({d['key'].product_id: identity_key for d in members})

    printings = tuple(printing(d, identity_of.get(d['key'].product_id), tuple(flags[d['key'].product_id]))
                      for d in drafts)

    for product_id in sorted(set(by_product) - ids):
        review.append(ReviewItem(FLAG_PRICE_WITHOUT_PRODUCT, (product_id,),
                                 f'{len(by_product[product_id])} price rows for a product not in the group'))

    return GroupResult(group_id=group_id, identities=tuple(sorted(identities, key=lambda i: i.identity_key)),
                       printings=tuple(p for p in printings if not p.scope.exclusion), review=tuple(review),
                       counts=counts_of(printings, identities, review),
                       excluded=tuple(p for p in printings if p.scope.exclusion))


def differing_details(members):
    """The DETAIL_FIELDS on which the products of one identity disagree. A missing value differs from a present one."""
    return [field for field in DETAIL_FIELDS if len({detail_value(d['extended'], field) for d in members}) > 1]


def detail_value(extended, field):
    """One of DETAIL_FIELDS as compared between products: None for no value, a multi-value field without order or repeats
    (the source writes `Sett;Sett`)."""
    raw = (extended.get(field) or '').strip()
    if raw in ('', NO_VALUE):
        return None
    if field in MULTI_VALUE_DETAILS:
        return tuple(sorted(set(split_values(raw)[0])))
    if field in STATS and raw == '0':
        card_types = split_values(extended.get('Card Type'))[0]
        if card_types and STATLESS_TYPES.issuperset(card_types):
            return None
    return raw


def facts_of(p):
    """The CardFacts of one PrintingCandidate. migrations/riftbound/007_card_facts.sql, 010_format_facts.sql and
    011_card_details.sql repeat these rules in SQL for the cards that were loaded before them.

    Some groups write a Power Cost of `0` and others leave the field out, so it is 0 when a card has an Energy Cost. Cards
    of STATLESS_TYPES have no cost to leave out. Some groups write a Might of `0` on Spells and Gear, which have none, so 0
    counts only for a Unit."""
    energy, power = (detail_value(p.extended, field) for field in ('Energy Cost', 'Power Cost'))
    energy_cost, power_cost = (int(raw) if raw and _COST.fullmatch(raw) else None for raw in (energy, power))
    statless = p.card_types and STATLESS_TYPES.issuperset(p.card_types)
    if power is None and energy_cost is not None and not statless:
        power_cost = 0
    raw = detail_value(p.extended, 'Might')
    might = int(raw) if raw and _COST.fullmatch(raw) else None
    if might == 0 and not set(types_within('Unit')).intersection(p.card_types):
        might = None
    rules = p.description_html
    # A field the source gives twice says nothing to a Format check: nobody knows which value is the card's.
    names = [name for name, _ in p.extended_entries]
    domain, tag, description = (p.extended[name] if names.count(name) == 1 else None for name in ('Domain', 'Tag', 'Description'))
    text = (description or '').strip()
    unique = True if _UNIQUE.search(text) else None if not text or 'unique' in text.lower() else False
    return CardFacts(tuple(sorted(set(p.card_types))), tuple(sorted(set(p.domains))), energy_cost, power_cost,
                     might, detail_value(p.extended, 'Rarity'), rules if rules and rules.strip() else None,
                     _recorded(domain), tuple(sorted(set(p.tags))) if _recorded(tag) else None, unique)


def _recorded(raw):
    """Whether a multi-value field has a value or says that there is none, in a form split_values can read."""
    values, unrecognised = split_values(raw)
    return bool(values) and not unrecognised or (raw or '').strip() == NO_VALUE


def draft(product, group_id, rows):
    """Everything about one product that needs no other product, plus the pending questions it raises."""
    entries = extended_entries(product)
    extended = extended_fields(entries)
    name = product.get('name') or ''
    base_name, marker, brackets = split_name(name)
    version = ()
    if approved := approved_version(name):
        base_name, labels = approved
        marker, version, brackets = ', '.join(labels), tuple(fold(label) for label in labels), ()
    number = number_of(extended)
    card_types, card_types_unparsed = split_values(extended.get('Card Type'))
    domains, domains_unparsed = split_values(extended.get('Domain'))
    tags, tags_unparsed = split_values(extended.get('Tag'))
    scope = scope_of(number, card_types, card_types_unparsed)
    repeated_card_type = sum(entry_name == 'Card Type' for entry_name, _ in entries) > 1
    if scope.looks_token and not scope.card_type_unparsed and not repeated_card_type:
        scope = replace(scope, exclusion='token')
    elif not entries:
        scope = replace(scope, exclusion='sealed')
    pending = []
    if not scope.exclusion and (not (scope.has_number and scope.has_card_type)
                                or scope.looks_token or scope.card_type_unparsed or repeated_card_type):
        missing = [label for label, present in (('Number', scope.has_number), ('Card Type', scope.has_card_type))
                   if not present]
        pending.append((FLAG_CARD_SCOPE_PENDING,
                        'no ' + ' or '.join(missing) if missing else 'Card Type includes Token'
                        if scope.looks_token else 'Card Type appears more than once' if repeated_card_type
                        else 'Card Type has an unrecognised separator'))
    # An approved label left no brackets above. Of the rest, only a sole Alternate Art is a version.
    if brackets and not (len(brackets) == 1 and marker is not None and fold(marker) == GROUPED_MARKER):
        pending.append((FLAG_MARKER_GROUPING_PENDING, 'bracketed parts ' + ', '.join(
            f'({part})' for part in brackets) + f' on proposed base name {base_name!r}'))
    names = [entry_name for entry_name, _ in entries]
    repeated = sorted({entry_name for entry_name in names if names.count(entry_name) > 1})
    if repeated:
        pending.append((FLAG_EXTENDED_FIELD_REPEATED, 'repeated: ' + ', '.join(repeated)))
    subtypes = tuple(dict.fromkeys(row.get('subTypeName') for row in rows))
    if any(subtype not in FINISH_BY_SUBTYPE for subtype in subtypes):
        pending.append((FLAG_FINISH_POLICY_PENDING, 'price subtype outside Normal and Foil: ' + ', '.join(
            repr(subtype) for subtype in subtypes if subtype not in FINISH_BY_SUBTYPE)))
    unparsed = [label for label, flagged in (('Card Type', card_types_unparsed), ('Domain', domains_unparsed),
                                             ('Tag', tags_unparsed)) if flagged]
    if unparsed:
        pending.append((FLAG_MULTI_VALUE_UNPARSED, 'kept raw: ' + ', '.join(unparsed)))
    return {'key': PrintingKey(group_id, product['productId']), 'product': product, 'extended': extended, 'entries': entries,
            'name': name, 'base_name': base_name, 'marker': marker, 'version': version, 'number': number, 'scope': scope,
            'card_types': card_types, 'domains': domains, 'tags': tags, 'rows': rows, 'subtypes': subtypes,
            'rules_text': rules_text(extended.get('Description')), 'pending': pending, 'flags': ()}


def printing(d, identity_key, flags):
    product, extended = d['product'], d['extended']
    flavor = extended.get('Flavor Text')
    editions = editions_of(d['rows'])
    if not d['rows'] and not d['scope'].exclusion and FLAG_CARD_SCOPE_PENDING not in flags:
        editions = (EditionCandidate(subtype=None, finish='unspecified', prices=()),)
    return PrintingCandidate(
        key=d['key'], name=d['name'], clean_name=product.get('cleanName'), base_name=d['base_name'],
        marker=d['marker'], identity_key=identity_key, number=d['number'], rarity=extended.get('Rarity') or None,
        scope=d['scope'], card_types=d['card_types'], domains=d['domains'], tags=d['tags'],
        energy_cost=extended.get('Energy Cost'), power_cost=extended.get('Power Cost'), might=extended.get('Might'),
        description_html=extended.get('Description'), flavor_text_html=flavor,
        flavor_text_plain=plain_text(flavor) if flavor is not None else None, image_url=product.get('imageUrl'),
        modified_on=product.get('modifiedOn'), extended=extended, extended_entries=d['entries'], price_subtypes=d['subtypes'],
        editions=editions, flags=flags)


def counts_of(printings, identities, review):
    counts = {'products': len(printings), 'excluded_products': sum(bool(p.scope.exclusion) for p in printings),
              'identities': len(identities),
              'editions': sum(len(p.editions) for p in printings),
              'products_without_identity': sum(1 for p in printings if p.identity_key is None),
              'products_flagged': sum(1 for p in printings if p.flags), 'review_items': len(review)}
    for item in review:
        counts[item.code] = counts.get(item.code, 0) + 1
    return counts
