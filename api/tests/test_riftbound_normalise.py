"""Riftbound TCGCSV group normaliser (#534), on synthetic groups only; no database, no network.

Case IDs are from docs/planning/shared-core/riftbound-catalog-acceptance.md. Review cases assert retention under the owner-approved rules. Unapproved labels remain in review;
confirmed Token records remain in the separate excluded-source list. No real source records are fixtures.
"""
import ast
import json
from pathlib import Path

import pytest

from app.games.riftbound.catalog.model import (
    FLAG_CARD_SCOPE_PENDING, FLAG_DUPLICATE_NUMBER_PENDING, FLAG_EXTENDED_FIELD_REPEATED, FLAG_FINISH_POLICY_PENDING,
    FLAG_IDENTITY_TEXT_CONFLICT,
    FLAG_MARKER_GROUPING_PENDING, FLAG_MULTI_VALUE_UNPARSED, FLAG_PRICE_WITHOUT_PRODUCT, FLAG_PRINTING_DETAILS_DIFFER,
    FLAGS)
from app.games.riftbound.catalog import model, normalize
from app.games.riftbound.catalog.normalize import SourceResponseError, normalise_group

NEXT_ID = iter(range(9000001, 9100000))


def product(name, number='001/100', card_type='Unit', group=900, domain='DomainA', tag=None, text='Synthetic text.',
            rarity='Common', product_id=None, **extra):
    fields = {'Number': number, 'Card Type': card_type, 'Domain': domain, 'Tag': tag, 'Description': text,
              'Rarity': rarity, **extra}
    pid = product_id or next(NEXT_ID)
    return {'productId': pid, 'name': name, 'cleanName': name, 'groupId': group,
            'imageUrl': f'https://example.invalid/{pid}.jpg', 'modifiedOn': '2026-01-01T00:00:00',
            'extendedData': [{'name': key, 'displayName': key, 'value': value}
                             for key, value in fields.items() if value is not None]}


def price(item, subtype, market=1.5):
    return {'productId': item['productId'], 'lowPrice': 1.0, 'midPrice': 1.25, 'highPrice': 2.0, 'marketPrice': market,
            'directLowPrice': None, 'subTypeName': subtype}


def by_id(result):
    return {p.key.product_id: p for p in result.printings}


def codes(result):
    return sorted(item.code for item in result.review)


def test_rb_id_01_alternate_art_is_one_identity_with_two_printings():
    base, alt = product('Synthetic Unit 01'), product('Synthetic Unit 01 (Alternate Art)', number='001a/100')
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Foil')])
    assert [(i.display_name, len(i.printings)) for i in result.identities] == [('Synthetic Unit 01', 2)]
    printings = by_id(result)
    assert printings[base['productId']].identity_key == printings[alt['productId']].identity_key is not None
    assert printings[alt['productId']].marker == 'Alternate Art'
    assert printings[alt['productId']].base_name == 'Synthetic Unit 01'
    assert result.review == ()


@pytest.mark.parametrize('text', ['Synthetic text.', None])
def test_rb_id_01_overnumbered_and_signature_join_the_card_without_explicit_evidence(text):
    """Owner decision, 2026-12-22 (#945): no longer only when the source gives every detail. These have no tag or cost."""
    names = ['Synthetic Unit 01' + label for label in ('', ' (Alternate Art)', ' (Overnumbered)', ' (Signature)')]
    items = [product(name, number=number, text=text)
             for name, number in zip(names, ('001/100', '001a/100', '101/100', '101*/100'))]
    result = normalise_group(items, [price(item, 'Foil') for item in items])
    assert [(i.display_name, len(i.printings)) for i in result.identities] == [('Synthetic Unit 01', 4)]
    assert [p.name for p in result.printings] == names and result.review == ()


@pytest.mark.parametrize('label', ['Overnumbered', 'Signature'])
def test_an_overnumbered_or_signature_card_may_share_its_cards_number(label):
    result = normalise_group([product('Synthetic Unit 01'), product(f'Synthetic Unit 01 ({label})')])
    assert [len(i.printings) for i in result.identities] == [2] and result.review == ()


def test_a_different_name_is_a_different_identity():
    first, second = product('Synthetic Unit 03, Alluring'), product('Synthetic Unit 03, Inquisitive', number='002/100')
    result = normalise_group([first, second], [price(first, 'Normal'), price(second, 'Normal')])
    assert sorted(i.display_name for i in result.identities) == ['Synthetic Unit 03, Alluring',
                                                                 'Synthetic Unit 03, Inquisitive']


def test_same_name_with_conflicting_text_goes_to_review_unmerged():
    """The Kai'Sa case: two products, one name, different rules text."""
    first = product('Synthetic Unit 04', text='Draw a card.')
    second = product('Synthetic Unit 04', number='002/100', text='Discard a card.')
    result = normalise_group([first, second], [price(first, 'Normal'), price(second, 'Normal')])
    assert result.identities == ()
    assert [p.identity_key for p in result.printings] == [None, None]
    assert all(FLAG_IDENTITY_TEXT_CONFLICT in p.flags for p in result.printings)
    [item] = result.review
    assert item.code == FLAG_IDENTITY_TEXT_CONFLICT
    assert item.product_ids == (first['productId'], second['productId'])


def test_alternate_art_with_conflicting_text_is_also_not_merged():
    base = product('Synthetic Unit 05', text='Draw a card.')
    alt = product('Synthetic Unit 05 (Alternate Art)', number='001a/100', text='Discard a card.')
    result = normalise_group([base, alt])
    assert result.identities == ()
    assert FLAG_IDENTITY_TEXT_CONFLICT in codes(result)


def test_case_whitespace_and_html_tags_alone_are_not_conflicts():
    base = product('Synthetic Unit 06', text='[KEYWORD]\r\n<br>\r\nDraw  a card.')
    alt = product('Synthetic Unit 06 (Alternate Art)', number='001a/100', text='[keyword] <b>draw a card.</b>')
    result = normalise_group([base, alt])
    assert [len(i.printings) for i in result.identities] == [2]
    assert FLAG_IDENTITY_TEXT_CONFLICT not in codes(result)


KEYWORD_TEXT = '[KEYWORD 2] <em>(You may pay 1 and 1 Resource as an additional cost.)</em><br>Draw 1.'


def base_and_alternate_art(text, other):
    base = product('Synthetic Unit 06', text=text)
    return base, product('Synthetic Unit 06 (Alternate Art)', number='001a/100', text=other)


@pytest.mark.parametrize('text,other', [
    (KEYWORD_TEXT, '[KEYWORD 2] <em>(You may pay 1 Resource as an additional cost.)</em><br>Draw 1.'),  # other wording
    (KEYWORD_TEXT, '[KEYWORD 2]<br>Draw 1.'),                                                    # none at all
    (KEYWORD_TEXT, '[KEYWORD 2] (You may pay 1 Resource as an additional cost.) Draw 1.'),       # no <em>
    (KEYWORD_TEXT, 'Keyword 2<br>Draw 1.'),                                                      # no brackets either
    ('[KEYWORD] a unit.', 'Keyword a unit.'),
    ('Play me there <em>(even if you control no unit).</em>', 'Play me there.'),                 # a full stop after it
])
def test_square_brackets_and_reminder_text_alone_are_not_conflicts(text, other):
    """Owner decision, 2026-12-22 (#945)."""
    result = normalise_group(base_and_alternate_art(text, other))
    assert [len(i.printings) for i in result.identities] == [2]
    assert result.review == ()


@pytest.mark.parametrize('text,other', [
    (KEYWORD_TEXT, '[KEYWORD 3] <em>(You may pay 1 and 1 Resource as an additional cost.)</em><br>Draw 1.'),
    (KEYWORD_TEXT, '[OTHER 2] <em>(You may pay 1 and 1 Resource as an additional cost.)</em><br>Draw 1.'),
    (KEYWORD_TEXT, '[KEYWORD 2] <em>(You may pay 1 and 1 Resource as an additional cost.)</em><br>Draw 2.'),
    (KEYWORD_TEXT, 'You may pay 1 and 1 Resource as an additional cost.<br>Draw 1.'),            # a rule, not a reminder
    (KEYWORD_TEXT, '[KEYWORD 2] You may pay 1 and 1 Resource as an additional cost.)<br>Draw 1.'),  # never opened
    (KEYWORD_TEXT, '[KEYWORD 2] <em>(You may pay 1 and 1 Resource as an additional cost.</em><br>Draw 1.'),  # never closed
    ('Kill an enemy (Fury) unit.', 'Kill an enemy (Calm) unit.'),                                # a symbol, not a reminder
    ('[EQUIP] (2 Runes)', '[EQUIP] (1 Rune)'),
    ('Pay (1 Fury Rune): draw 1.', 'Pay (2 Calm Rune): draw 1.'),
    ('Draw 1.', 'Draw 1'),
    ('[KEYWORD]', None),
])
def test_any_other_difference_in_rules_text_goes_to_review_unmerged(text, other):
    base, alt = base_and_alternate_art(text, other)
    result = normalise_group([base, alt])
    assert result.identities == ()
    assert [p.identity_key for p in result.printings] == [None, None]
    [item] = result.review
    assert (item.code, item.product_ids) == (FLAG_IDENTITY_TEXT_CONFLICT, (base['productId'], alt['productId']))


NOTES = {
    'prize wall': 'Disclaimer: This product page is for the Prize Wall printing of this Metal card. This card is only '
                  'available as non-foil.',
    'best of': 'Disclaimer: This product page is for the "Best of" printing of this Metal card. This card is only available '
               'as foil.',
    'serialized': 'Please Note: This card is part of a serialized printing that includes cards stamped from 1 to 2025. The '
                  'number on the card you receive will vary from the number pictured in the listing unless otherwise shown '
                  'in a Listing with Photo.',
}
WALL, OVERSIZED = NOTES['prize wall'], 'This card is considered oversized - it is not the standard size for Riftbound cards.'


@pytest.mark.parametrize('note', NOTES.values(), ids=NOTES)
@pytest.mark.parametrize('text,noted', [
    ('Draw 1.', '<strong>{}</strong><br>Draw 1.'),
    ('Draw 1.', 'Draw 1.<br>\n<em>{}</em>'),
    (KEYWORD_TEXT, '{} Keyword 2 Draw 1.'),
    (None, '{}'),
], ids=['first', 'last', 'first with other approved differences', 'nothing else'])
def test_a_sellers_note_alone_is_not_a_conflict(note, text, noted):
    """Owner decision, 2026-12-22 (#945)."""
    result = normalise_group(base_and_alternate_art(text, noted.format(note)))
    assert [len(i.printings) for i in result.identities] == [2]
    assert result.review == ()


@pytest.mark.parametrize('noted', [
    f'Draw 1. {WALL.replace("only", "also")}',      # one word changed
    f'Draw 1. {WALL} It is new.',                   # more after it
    f'Draw 1. New {WALL}',                          # more before it
    f'Draw 1. {WALL[:-1]}',                         # cut short
    f'Draw {WALL} 1.',                              # in the middle
    f'{WALL}Draw 1.',                               # no space after it
    f'Draw 1.{WALL}',                               # no space before it
    f'{WALL} Draw 1. {NOTES["best of"]}',           # one at each end
    f'Draw 1. {WALL} {WALL}',                       # twice
    f'Draw 1. {OVERSIZED}', f'{OVERSIZED} Draw 1.',  # a note the owner didn't include
])
def test_any_other_note_goes_to_review(noted):
    result = normalise_group(base_and_alternate_art('Draw 1.', noted))
    assert result.identities == () and codes(result) == [FLAG_IDENTITY_TEXT_CONFLICT]


def test_a_note_does_not_hide_a_difference_in_the_rules():
    result = normalise_group(base_and_alternate_art('Draw 1.', f'{WALL} Draw 2.'))
    assert result.identities == () and codes(result) == [FLAG_IDENTITY_TEXT_CONFLICT]


def test_alternate_art_is_grouped_only_as_the_sole_bracketed_part_of_a_name():
    plain = product('Synthetic Unit 07 (Alternate Art)', number='001a/100')
    nested = product('Synthetic Unit 08 (Metal) (Alternate Art)', number='002a/100')
    inner = product('Synthetic Unit 09 (Metal)', number='003/100')
    leading = product('Synthetic Unit 10 (271) Token Copy', number='004/100')
    result = normalise_group([plain, nested, inner, leading])
    printings = by_id(result)
    assert printings[plain['productId']].identity_key is not None
    for item in (nested, inner, leading):
        kept = printings[item['productId']]
        assert kept.identity_key is None and FLAG_MARKER_GROUPING_PENDING in kept.flags
    assert printings[nested['productId']].base_name == 'Synthetic Unit 08 (Metal)'
    assert printings[nested['productId']].marker == 'Alternate Art'
    assert [i.product_ids for i in result.review if i.code == FLAG_MARKER_GROUPING_PENDING] == [
        (nested['productId'],), (inner['productId'],), (leading['productId'],)]


def test_rb_scope_01_a_product_with_number_and_card_type_has_no_scope_flag():
    item = product('Synthetic Unit 01')
    [kept] = normalise_group([item], [price(item, 'Normal')]).printings
    assert FLAG_CARD_SCOPE_PENDING not in kept.flags
    assert (kept.scope.has_number, kept.scope.has_card_type, kept.scope.looks_sealed, kept.scope.looks_token) == (
        True, True, False, False)
    assert kept.number == '001/100'


@pytest.mark.parametrize('case, item, expected', [
    # Approved scope rule: incomplete evidence stays in the output for review.
    ('RB-SCOPE-02 some data', product('Synthetic Booster Pack', number=None, card_type=None, domain=None, rarity=None),
     (False, False, True, False)),
    ('RB-SCOPE-04 number, no card type', product('Synthetic Unit 07', card_type=None), (True, False, False, False)),
])
def test_rb_scope_incomplete_evidence_is_retained_classified_and_flagged(case, item, expected):
    result = normalise_group([item], [price(item, 'Normal')])
    [kept] = result.printings
    assert (kept.scope.has_number, kept.scope.has_card_type, kept.scope.looks_sealed, kept.scope.looks_token) == expected
    assert FLAG_CARD_SCOPE_PENDING in kept.flags
    assert kept.identity_key is None and result.identities == ()  # no identity without enough scope evidence
    assert result.counts['products'] == 1 and result.counts[FLAG_CARD_SCOPE_PENDING] == 1
    assert kept.name == item['name'] and kept.editions  # nothing lost


def test_the_literal_none_is_no_card_type_and_no_domain():
    item = product('Synthetic Unit 09', card_type='None', domain='None')
    [kept] = normalise_group([item]).printings
    assert kept.card_types == () and kept.domains == ()
    assert FLAG_CARD_SCOPE_PENDING in kept.flags
    assert kept.extended['Card Type'] == 'None'  # the raw value stays


def test_rb_pe_04_the_same_number_in_two_groups_is_two_printings():
    one, two = product('Synthetic Unit 01', group=900), product('Synthetic Promo 01', group=901)
    first, second = normalise_group([one]), normalise_group([two])
    assert first.printings[0].number == second.printings[0].number == '001/100'
    assert first.printings[0].key != second.printings[0].key
    assert (first.printings[0].key.group_id, second.printings[0].key.group_id) == (900, 901)


def test_rb_pe_05_duplicate_numbers_hold_only_affected_products():
    one, two = product('Synthetic Unit 10'), product('Synthetic Unit 11')  # both 001/100
    other = product('Synthetic Unit 12', number='002/100')
    result = normalise_group([one, two, other], [price(p, 'Normal') for p in (one, two, other)])
    printings = by_id(result)
    assert FLAG_DUPLICATE_NUMBER_PENDING in printings[one['productId']].flags
    assert FLAG_DUPLICATE_NUMBER_PENDING in printings[two['productId']].flags
    assert FLAG_DUPLICATE_NUMBER_PENDING not in printings[other['productId']].flags
    [item] = [i for i in result.review if i.code == FLAG_DUPLICATE_NUMBER_PENDING]
    assert item.product_ids == (one['productId'], two['productId'])
    assert len(result.printings) == 3 and len(result.identities) == 3  # nothing refused, all three kept


def test_the_source_number_form_is_kept():
    numbers = ['2/100', '7a/100', '101*/100', 'P-001', '001/100']
    items = [product(f'Synthetic Unit {n}', number=number) for n, number in enumerate(numbers, 20)]
    assert [p.number for p in normalise_group(items).printings] == numbers


def test_rb_fin_01_normal_and_foil_are_two_editions_on_one_printing():
    item = product('Synthetic Unit 01')
    [kept] = normalise_group([item], [price(item, 'Normal', 1.0), price(item, 'Foil', 3.0)]).printings
    assert [(e.subtype, e.finish) for e in kept.editions] == [('Normal', 'normal'), ('Foil', 'foil')]
    assert kept.editions[1].prices[0].market == 3.0  # prices are carried as data
    assert kept.price_subtypes == ('Normal', 'Foil')
    assert FLAG_FINISH_POLICY_PENDING not in kept.flags


@pytest.mark.parametrize('subtype, finish', [('Foil', 'foil'), ('Normal', 'normal')])
def test_rb_fin_02_and_03_only_the_observed_finish_is_an_edition(subtype, finish):
    item = product('Synthetic Unit 01')
    [kept] = normalise_group([item], [price(item, subtype)]).printings
    assert [(e.subtype, e.finish) for e in kept.editions] == [(subtype, finish)]


def test_rb_fin_04_an_eligible_unpriced_product_has_one_unspecified_edition():
    item = product('Synthetic Unit 01')
    result = normalise_group([item], [])
    [kept] = result.printings
    assert [(e.subtype, e.finish, e.prices) for e in kept.editions] == [(None, 'unspecified', ())]
    assert kept.price_subtypes == ()
    assert FLAG_FINISH_POLICY_PENDING not in kept.flags
    assert result.review == ()


def test_rb_fin_06_an_unknown_subtype_is_kept_and_flagged():
    item = product('Synthetic Unit 01')
    result = normalise_group([item], [price(item, 'Normal'), price(item, 'Synthetic Finish', 9.0)])
    [kept] = result.printings
    unknown = [e for e in kept.editions if e.subtype == 'Synthetic Finish']
    assert len(unknown) == 1 and unknown[0].finish is None and unknown[0].prices[0].market == 9.0
    assert unknown[0].flags == (FLAG_FINISH_POLICY_PENDING,)
    assert FLAG_FINISH_POLICY_PENDING in kept.flags
    assert [e.finish for e in kept.editions if e.subtype == 'Normal'] == ['normal']


def test_rb_promo_01_a_promo_without_rarity_is_not_an_error():
    item = product('Synthetic Promo 01', group=901, number='P-001', rarity=None)
    result = normalise_group([item], [price(item, 'Normal')])
    [kept] = result.printings
    assert kept.rarity is None and kept.flags == () and len(kept.editions) == 1
    assert result.review == ()


@pytest.mark.parametrize('missing', [[], None])
def test_rb_promo_02_a_product_without_any_card_data_is_sealed_and_never_a_card(missing):
    """Owner decision, 2026-12-22 (#945)."""
    pack, card = product('Synthetic Booster Display Case'), product('Synthetic Unit 01')
    pack['extendedData'] = missing
    result = normalise_group([pack, card], [price(pack, 'Normal')])
    assert [p.name for p in result.printings] == ['Synthetic Unit 01'] and result.review == ()
    [sealed] = result.excluded
    assert (sealed.name, sealed.scope.exclusion) == ('Synthetic Booster Display Case', 'sealed')


def test_a_promo_with_some_card_data_but_no_number_or_card_type_is_kept_for_review():
    pack = product('Synthetic Promo Pack', group=901, number=None, card_type=None, domain=None, rarity=None)
    result = normalise_group([pack], [price(pack, 'Normal')])
    assert len(result.printings) == 1 and FLAG_CARD_SCOPE_PENDING in result.printings[0].flags
    assert result.printings[0].scope.looks_sealed


def test_rb_dom_01_a_semicolon_splits_domains():
    item = product('Synthetic Unit 01', domain='DomainA;DomainB')
    [kept] = normalise_group([item]).printings
    assert kept.domains == ('DomainA', 'DomainB')
    assert FLAG_MULTI_VALUE_UNPARSED not in kept.flags


def test_rb_dom_03_a_missing_domain_is_an_empty_list():
    item = product('Synthetic Unit 01', domain=None)
    [kept] = normalise_group([item]).printings
    assert kept.domains == () and kept.flags.count(FLAG_MULTI_VALUE_UNPARSED) == 0


@pytest.mark.parametrize('raw', ['DomainA,DomainB', 'DomainA/DomainB', 'DomainA | DomainB', 'DomainA & DomainB'])
def test_rb_dom_04_another_delimiter_is_kept_raw_and_flagged(raw):
    item = product('Synthetic Unit 01', domain=raw)
    result = normalise_group([item])
    [kept] = result.printings
    assert kept.domains == (raw,)
    assert FLAG_MULTI_VALUE_UNPARSED in kept.flags
    assert [i.code for i in result.review if i.code == FLAG_MULTI_VALUE_UNPARSED] == [FLAG_MULTI_VALUE_UNPARSED]


def test_rb_dom_05_tags_are_split_like_domains_and_kept_apart():
    item = product('Synthetic Unit 01', domain='DomainA', tag='TagA;Tag B;TagC')
    [kept] = normalise_group([item]).printings
    assert kept.tags == ('TagA', 'Tag B', 'TagC')
    assert kept.domains == ('DomainA',)
    other = product('Synthetic Unit 02', number='002/100', tag='TagA,TagB')
    [raw] = normalise_group([other]).printings
    assert raw.tags == ('TagA,TagB',) and FLAG_MULTI_VALUE_UNPARSED in raw.flags


def test_flavor_text_html_is_kept_raw_with_a_plain_copy():
    item = product('Synthetic Unit 01', **{'Flavor Text': '<em>"Synthetic &amp; quiet."</em>'})
    [kept] = normalise_group([item]).printings
    assert kept.flavor_text_html == '<em>"Synthetic &amp; quiet."</em>'
    assert kept.flavor_text_plain == '"Synthetic & quiet."'
    [none] = normalise_group([product('Synthetic Unit 02')]).printings
    assert none.flavor_text_html is None and none.flavor_text_plain is None


def test_a_price_for_a_product_not_in_the_group_is_reported():
    item = product('Synthetic Unit 01')
    stray = {'productId': 9099999, 'marketPrice': 1.0, 'subTypeName': 'Normal'}
    result = normalise_group([item], [price(item, 'Normal'), stray])
    assert [(i.code, i.product_ids) for i in result.review] == [(FLAG_PRICE_WITHOUT_PRODUCT, (9099999,))]


def test_no_product_and_no_price_row_is_lost_and_the_output_is_ordered():
    items = [product('Synthetic Unit 01'), product('Synthetic Unit 01 (Signature)', number='101*/100'),
             product('Synthetic Booster', number=None, card_type=None), product('Synthetic Unit 02', number='001/100'),
             product('Synthetic Unit 03', number='003/100', domain='A,B')]
    rows = [price(items[0], 'Normal'), price(items[0], 'Foil'), price(items[1], 'Mystery'), price(items[3], 'Foil')]
    result = normalise_group(list(reversed(items)), rows)
    assert [p.key.product_id for p in result.printings] == sorted(i['productId'] for i in items)
    assert sum(len(e.prices) for p in result.printings for e in p.editions) == len(rows)
    assert result.counts['products'] == 5 and result.counts['editions'] == 5
    assert normalise_group(items, rows) == result  # same input, same result


def test_a_response_object_and_a_bare_list_give_the_same_result():
    item = product('Synthetic Unit 01')
    rows = [price(item, 'Normal')]
    envelope = normalise_group({'success': True, 'errors': [], 'results': [item]},
                               {'success': True, 'errors': [], 'results': rows})
    assert envelope == normalise_group([item], rows)


def test_a_synthetic_group_file_round_trips():
    directory = Path(__file__).parent / 'fixtures' / 'riftbound_synthetic'
    products = json.loads((directory / 'group-900-products.json').read_text())
    prices = json.loads((directory / 'group-900-prices.json').read_text())
    result = normalise_group(products, prices)
    assert result.group_id == 900
    assert result.counts['products'] == len(result.printings) + len(result.excluded) == len(products['results'])
    assert all(p.image_url.startswith('https://example.invalid/') for p in result.printings)
    assert 'sealed' in {p.scope.exclusion for p in result.excluded}
    assert {FLAG_MULTI_VALUE_UNPARSED, FLAG_FINISH_POLICY_PENDING, FLAG_DUPLICATE_NUMBER_PENDING,
            FLAG_IDENTITY_TEXT_CONFLICT} == set(codes(result))


def alternate_pair(**overrides):
    """A base card and its Alternate Art with the same details, except for the given product() arguments."""
    details = {'domain': 'DomainA', 'tag': 'TagA;TagB', 'card_type': 'Unit', 'rarity': 'Common',
               'Energy Cost': '3', 'Power Cost': '0', 'Might': '2'}
    base = product('Synthetic Unit 20', **details)
    alt = product('Synthetic Unit 20 (Alternate Art)', number='001a/100', **{**details, **overrides})
    return base, alt


def test_printings_with_conflicting_details_are_kept_unmerged_for_review():
    """Decision 5: unmerged candidates do not assert distinct underlying cards."""
    base, alt = alternate_pair(domain=None, tag='TagC')
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Normal')])
    assert result.identities == ()
    assert all(p.identity_key is None and FLAG_PRINTING_DETAILS_DIFFER in p.flags for p in result.printings)
    assert FLAG_IDENTITY_TEXT_CONFLICT not in codes(result)
    [item] = [i for i in result.review if i.code == FLAG_PRINTING_DETAILS_DIFFER]
    assert item.product_ids == (base['productId'], alt['productId'])
    assert 'Domain' in item.detail and 'Tag' in item.detail and 'Might' not in item.detail
    assert [p.domains for p in result.printings] == [('DomainA',), ()]  # every value is still on its printing


@pytest.mark.parametrize('field, override', [
    ('Domain', {'domain': 'DomainB'}), ('Tag', {'tag': 'TagC'}), ('Card Type', {'card_type': 'Spell'}),
    ('Energy Cost', {'Energy Cost': '4'}), ('Power Cost', {'Power Cost': '1'}), ('Might', {'Might': '3'})])
def test_each_compared_detail_is_named_when_it_differs(field, override):
    base, alt = alternate_pair(**override)
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Normal')])
    [item] = [i for i in result.review if i.code == FLAG_PRINTING_DETAILS_DIFFER]
    assert item.detail.endswith('differ on ' + field)
    assert result.identities == ()
    assert all(p.identity_key is None for p in result.printings)


def test_a_difference_in_rarity_alone_is_not_a_details_difference():
    """Rarity belongs to each printing; artwork versions are expected to differ in it."""
    base, alt = alternate_pair(rarity='Showcase')
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Normal')])
    assert [len(i.printings) for i in result.identities] == [2]
    assert FLAG_PRINTING_DETAILS_DIFFER not in codes(result)
    assert all(p.flags == () for p in result.printings)
    assert {p.rarity for p in result.printings} == {'Common', 'Showcase'}


def test_matching_details_and_a_different_order_of_values_are_not_flagged():
    base = product('Synthetic Unit 21', domain='DomainA;DomainB', tag='TagA;TagB')
    alt = product('Synthetic Unit 21 (Alternate Art)', number='001a/100', domain='DomainB;DomainA', tag='TagB;TagA')
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Normal')])
    assert FLAG_PRINTING_DETAILS_DIFFER not in codes(result)
    assert all(FLAG_PRINTING_DETAILS_DIFFER not in p.flags for p in result.printings)


def test_a_repeated_tag_is_not_a_details_difference():
    """The source writes one tag twice on some promos (`Sett;Sett`)."""
    base, alt = alternate_pair(tag='TagA;TagA')
    base['extendedData'] = [{**e, 'value': 'TagA'} if e['name'] == 'Tag' else e for e in base['extendedData']]
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Normal')])
    assert [len(i.printings) for i in result.identities] == [2] and result.review == ()


@pytest.mark.parametrize('card_type, grouped', [('Rune', True), ('Legend', True), ('Battlefield', True), ('Unit', False)])
def test_zero_and_no_value_are_the_same_only_on_card_types_without_cost_or_might(card_type, grouped):
    """The source writes `0` for a Rune's cost and Might in some sets and leaves the fields out in others."""
    zero = {'Energy Cost': '0', 'Power Cost': '0', 'Might': '0'}
    base = product('Synthetic Card 22', card_type=card_type, **zero)
    alt = product('Synthetic Card 22 (Alternate Art)', number='001a/100', card_type=card_type)
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Normal')])
    assert [len(i.printings) for i in result.identities] == ([2] if grouped else [])
    assert codes(result) == ([] if grouped else [FLAG_PRINTING_DETAILS_DIFFER])


def test_a_cost_on_a_card_type_without_costs_is_still_a_details_difference():
    base = product('Synthetic Legend 23', card_type='Legend', **{'Energy Cost': '2'})
    alt = product('Synthetic Legend 23 (Alternate Art)', number='001a/100', card_type='Legend')
    assert codes(normalise_group([base, alt])) == [FLAG_PRINTING_DETAILS_DIFFER]


def test_a_price_observation_reads_the_sources_own_fields():
    rows = json.loads((Path(__file__).parent / 'fixtures/riftbound_tcgcsv/group-24344-prices.json').read_text())
    [kept] = normalise_group([{**product('Brazen Buccaneer'), 'productId': 652772}], rows).printings
    assert [(e.finish, e.prices) for e in kept.editions] == [
        ('normal', (model.PriceObservation(low=0.01, mid=0.2, high=15.0, market=0.07, direct_low=None),)),
        ('foil', (model.PriceObservation(low=0.04, mid=0.25, high=3.0, market=0.14, direct_low=None),))]


def test_every_flag_the_normaliser_emits_is_in_flags():
    assert {value for name, value in vars(model).items() if name.startswith('FLAG_')} == set(FLAGS)
    directory = Path(__file__).parent / 'fixtures' / 'riftbound_synthetic'
    grouped = normalise_group(json.loads((directory / 'group-900-products.json').read_text()),
                              json.loads((directory / 'group-900-prices.json').read_text()))
    repeated = product('Synthetic Unit 30')
    repeated['extendedData'].append({'name': 'Number', 'displayName': 'Number', 'value': '002/100'})
    stray = {'productId': 9099999, 'marketPrice': 1.0, 'subTypeName': 'Normal'}
    detail = normalise_group(list(alternate_pair(domain='DomainB')), [stray])
    emitted = set()
    for result in (grouped, normalise_group([repeated], [stray]), detail):
        emitted |= {item.code for item in result.review}
        emitted |= {flag for p in result.printings for flag in p.flags}
        emitted |= {flag for p in result.printings for e in p.editions for flag in e.flags}
    assert FLAG_EXTENDED_FIELD_REPEATED in emitted and FLAG_PRINTING_DETAILS_DIFFER in emitted
    assert FLAG_PRICE_WITHOUT_PRODUCT in emitted
    assert emitted <= set(FLAGS)


@pytest.mark.parametrize('payload', [
    {'success': False, 'errors': ['Rate limited'], 'results': []},
    {'success': True, 'errors': ['Something'], 'results': []},
    {'success': True, 'errors': []},
    {'success': True, 'errors': [], 'results': None},
])
def test_a_failed_or_incomplete_response_is_not_an_empty_group(payload):
    with pytest.raises(SourceResponseError):
        normalise_group(payload, [])
    with pytest.raises(SourceResponseError):
        normalise_group([], payload)


def test_a_successful_empty_response_is_an_empty_group():
    result = normalise_group({'success': True, 'errors': [], 'results': []}, {'success': True, 'errors': [], 'results': []})
    assert result.printings == ()


def test_a_card_type_with_an_unrecognised_separator_is_scope_pending_and_gets_no_identity():
    item = product('Synthetic Unit 11', card_type='Unit, Token')
    result = normalise_group([item], [price(item, 'Normal')])
    [kept] = result.printings
    assert kept.card_types == ('Unit, Token',) and kept.scope.card_type_unparsed
    assert {FLAG_CARD_SCOPE_PENDING, FLAG_MULTI_VALUE_UNPARSED} <= set(kept.flags)
    assert kept.identity_key is None and result.identities == ()


def test_a_repeated_extended_field_keeps_every_value_and_is_flagged():
    item = product('Synthetic Unit 12')
    item['extendedData'].append({'name': 'Number', 'displayName': 'Number', 'value': '002/100'})
    result = normalise_group([item], [price(item, 'Normal')])
    [kept] = result.printings
    assert [value for name, value in kept.extended_entries if name == 'Number'] == ['001/100', '002/100']
    assert len(kept.extended_entries) == len(item['extendedData'])
    assert FLAG_EXTENDED_FIELD_REPEATED in kept.flags
    assert kept.identity_key is None  # which Number or Description counts is not decided here
    assert [i.code for i in result.review if i.code == FLAG_EXTENDED_FIELD_REPEATED] == [FLAG_EXTENDED_FIELD_REPEATED]


def test_a_printing_candidate_is_hashable():
    item = product('Synthetic Unit 13')
    [kept] = normalise_group([item], [price(item, 'Normal')]).printings
    assert isinstance(hash(kept), int)


@pytest.mark.parametrize('products', [
    [{'name': 'x', 'groupId': 900}],
    [{'productId': 9000001}],
    [product('Synthetic Unit 01', product_id=9000001), product('Synthetic Unit 02', product_id=9000001)],
    [product('Synthetic Unit 01', group=900), product('Synthetic Unit 02', group=901)],
    'not a list',
    [{**product('Synthetic Unit 01'), 'extendedData': [{'value': 'x'}]}],
    [{**product('Synthetic Unit 01'), 'extendedData': [{'name': 'Number', 'value': 1}]}],
    [{**product('Synthetic Unit 01'), 'extendedData': 'x'}],
    [{**product('Synthetic Unit 01'), 'name': 5}],
])
def test_a_structurally_broken_payload_is_refused_loudly(products):
    with pytest.raises(ValueError):
        normalise_group(products)


def test_a_price_row_without_an_integer_product_id_is_refused_loudly():
    item = product('Synthetic Unit 01')
    for stray in ({'subTypeName': 'Normal'}, {'productId': None, 'subTypeName': 'Normal'}):
        with pytest.raises(ValueError):
            normalise_group([item], [price(item, 'Normal'), stray, {**stray, 'productId': 9099999}])


def test_an_empty_group_gives_an_empty_result():
    result = normalise_group({'results': []}, {'results': []})
    assert (result.group_id, result.printings, result.identities, result.review) == (None, (), (), ())


def test_the_module_imports_no_pokemon_code():
    root = Path(__file__).parents[1] / 'app' / 'games' / 'riftbound'
    for path in root.rglob('*.py'):
        for node in ast.walk(ast.parse(path.read_text())):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else (
                [node.module or ''] if isinstance(node, ast.ImportFrom) else [])
            assert not any('pokemon' in name for name in names), path


@pytest.mark.parametrize('card_type', ['Token', 'Unit;Token', 'Unit;Battlefield;Token', 'Gear;Token'])
@pytest.mark.parametrize('number', [None, 'T01'])
def test_explicit_token_types_are_excluded_and_the_source_data_is_retained(card_type, number):
    item = product('Synthetic token-shaped product', card_type=card_type, number=number)
    result = normalise_group([item], [price(item, 'Foil')])
    assert result.printings == result.identities == ()
    [excluded] = result.excluded
    assert excluded.scope.exclusion == 'token' and excluded.identity_key is None
    assert excluded.extended_entries == tuple((e['name'], e['value']) for e in item['extendedData'])
    assert excluded.editions[0].prices[0].market == 1.5  # retained source observation, not a catalog proposal
    assert FLAG_CARD_SCOPE_PENDING not in excluded.flags
    assert result.counts['products'] == result.counts['excluded_products'] == 1
    assert normalise_group([item]).excluded[0].editions == ()


@pytest.mark.parametrize('first,second', [('Token', 'Unit'), ('Unit', 'Token')])
def test_a_conflicting_repeated_token_type_is_not_a_confirmed_exclusion(first, second):
    item = product('Synthetic ambiguous type', card_type=first)
    item['extendedData'].append({'name': 'Card Type', 'value': second})
    result = normalise_group([item])
    assert result.excluded == ()
    [kept] = result.printings
    assert kept.scope.exclusion is None
    assert {FLAG_CARD_SCOPE_PENDING, FLAG_EXTENDED_FIELD_REPEATED} <= set(kept.flags)
    assert kept.editions == ()


@pytest.mark.parametrize('number,card_type', [(None, 'Unit'), ('001/100', None), (None, None),
                                                   ('001/100', 'Unit,Token')])
def test_incomplete_or_ambiguous_scope_gets_no_invented_edition(number, card_type):
    result = normalise_group([product('Synthetic Booster Token name alone', number=number, card_type=card_type)])
    assert result.excluded == ()  # a name or a missing field never confirms a sealed product or Token
    [kept] = result.printings
    assert FLAG_CARD_SCOPE_PENDING in kept.flags and kept.editions == ()
    assert FLAG_FINISH_POLICY_PENDING not in kept.flags


@pytest.mark.parametrize('label', ['Unknown Label', 'Metal', 'Prize Wall'])
def test_name_and_number_matches_and_suffix_stripping_are_not_version_evidence(label):
    base = product('Synthetic Unit 40', text=None)
    labelled = product('Synthetic Unit 40 (' + label + ')', text=None)
    result = normalise_group([base, labelled])
    kept = by_id(result)[labelled['productId']]
    assert kept.identity_key is None and FLAG_MARKER_GROUPING_PENDING in kept.flags
    assert FLAG_DUPLICATE_NUMBER_PENDING in kept.flags
    assert [len(i.printings) for i in result.identities] == [1]


@pytest.mark.parametrize('case,override', [('fervent-shape', {'tag': 'TagC'}),
                                               ('graceful-shape', {'domain': None}),
                                               ('forge-god-shape', {'domain': 'DomainB', 'tag': 'TagC'})])
def test_conflicting_detail_shapes_keep_all_source_records_and_prices(case, override):
    base, alt = alternate_pair(**override)
    result = normalise_group([base, alt], [price(base, 'Normal'), price(alt, 'Foil')])
    assert result.identities == () and len(result.printings) == 2
    for raw in (base, alt):
        kept = by_id(result)[raw['productId']]
        assert kept.identity_key is None and FLAG_PRINTING_DETAILS_DIFFER in kept.flags
        assert kept.extended_entries == tuple((e['name'], e['value']) for e in raw['extendedData'])
        assert len(kept.editions[0].prices) == 1


# Alternate Art conflicts hold both cards (2026-11-09). A label in APPROVED_LABELS is held alone (2026-12-22, #945).
HELD_ALONE = pytest.mark.parametrize('label,alone', [('Overnumbered', True), ('Signature', True), ('Alternate Art', False)])


@HELD_ALONE
@pytest.mark.parametrize('field,override', [
    ('Domain', {'domain': 'DomainB'}), ('Tag', {'tag': 'TagC'}), ('Card Type', {'card_type': 'Spell'}),
    ('Energy Cost', {'Energy Cost': '4'}), ('Power Cost', {'Power Cost': '1'}), ('Might', {'Might': '3'})])
def test_a_label_detail_conflict_keeps_all_products_with_their_data_and_prices(label, alone, field, override):
    base, labelled = alternate_pair(**override)
    labelled['name'] = 'Synthetic Unit 20 (' + label + ')'
    result = normalise_group([base, labelled], [price(base, 'Normal'), price(labelled, 'Foil')])
    held = [labelled['productId']] if alone else [base['productId'], labelled['productId']]
    assert [len(i.printings) for i in result.identities] == ([1] if alone else [])
    [review] = result.review
    assert (review.code, review.product_ids) == (FLAG_PRINTING_DETAILS_DIFFER, tuple(held))
    assert review.detail.endswith(' on ' + field)
    for raw in (base, labelled):
        kept = by_id(result)[raw['productId']]
        assert (kept.identity_key is None) == (raw['productId'] in held)
        assert kept.flags == ((FLAG_PRINTING_DETAILS_DIFFER,) if raw['productId'] in held else ())
        assert kept.extended_entries == tuple((e['name'], e['value']) for e in raw['extendedData'])
        assert kept.editions[0].prices[0].market == 1.5


@pytest.mark.parametrize('label', ['Unknown Label', 'Metal', 'Prize Wall', 'Oversized'])
def test_unapproved_labels_stay_pending_with_complete_matching_evidence(label):
    base, labelled = alternate_pair()
    labelled['name'] = 'Synthetic Unit 20 (' + label + ')'
    result = normalise_group([base, labelled])
    kept = by_id(result)[labelled['productId']]
    assert kept.identity_key is None and FLAG_MARKER_GROUPING_PENDING in kept.flags
    assert [len(i.printings) for i in result.identities] == [1]


@HELD_ALONE
def test_text_and_detail_conflicts_both_flag_every_held_printing(label, alone):
    base, labelled = alternate_pair(tag='TagC', text='Conflicting synthetic rules.')
    labelled['name'] = 'Synthetic Unit 20 (' + label + ')'
    result = normalise_group([base, labelled])
    printings, both = by_id(result), {FLAG_IDENTITY_TEXT_CONFLICT, FLAG_PRINTING_DETAILS_DIFFER}
    assert set(printings[labelled['productId']].flags) == both
    assert set(printings[base['productId']].flags) == (set() if alone else both)
    assert [i.printings for i in result.identities] == ([(printings[base['productId']].key,)] if alone else [])


def test_the_approved_version_labels_are_exactly_those_the_owner_approved():
    """The owner's decision of 2026-12-22 (#945), which left out Oversized, Fist Bump Promo, 272 and 273. Adding or removing
    an entry is the owner's decision too. Change this test only with that decision, and name it here."""
    assert normalize.APPROVED_LABELS == {
        ('overnumbered',),
        ('signature',),
        ('metal', 'prize wall'),
        ('metal', 'best of'),
        ('champion',),
        ('top 8',),
        ('a',),
        ('b',),
        ('r01a',), ('r02a',), ('r03a',), ('r04a',), ('r05a',), ('r06a',),
        ('r01b',), ('r02b',), ('r03b',), ('r04b',), ('r05b',), ('r06b',),
        ('r01c',), ('r02c',), ('r03c',), ('r04c',), ('r05c',), ('r06c',),
        ('heartsteel overnumbered',),
        ('heartsteel signature',),
        ('k/da special art card',),
        ('t1 worlds champion player bundle',),
        ('t1 worlds champion signature edition bundle',),
        ('t1 worlds champion signature edition bundle', 'serial numbered'),
        ('starter',),
        ('ultimate',),
        ('launch exclusive',),
        ('gg ez',),
    }


def test_the_labels_that_set_a_finish_are_exactly_those_the_owner_chose():
    """The owner's decision of 2026-12-24 (#1006). Change this test only with another decision, and name it here."""
    assert normalize.FINISH_BY_LABELS == {
        ('metal', 'prize wall'): 'metal', ('metal', 'best of'): 'metal',
        ('t1 worlds champion signature edition bundle', 'serial numbered'): 'foil'}
    assert normalize.FINISH_BY_LABELS.keys() <= normalize.APPROVED_LABELS


@pytest.mark.parametrize('name,finish', [
    ('Synthetic Unit 30 (Metal) (Prize Wall)', 'metal'), ('Synthetic Unit 30 (METAL)  (Best  of)', 'metal'),
    ('Synthetic Unit 30 (T1 Worlds Champion Signature Edition Bundle) (Serial Numbered)', 'foil'),
    ('Synthetic Unit 30 (T1 Worlds Champion Signature Edition Bundle)', None),
    ('Synthetic Unit 30 (T1 Worlds Champion Player Bundle)', None), ('Synthetic Unit 30 (Metal)', None),
    ('Synthetic Unit 30 (Best Of) (Metal)', None), ('Synthetic Unit 30 (Metal) (Best Of) (Signature)', None),
    ('Synthetic Unit 30', None)])
def test_only_a_whole_set_of_labels_sets_a_finish(name, finish):
    assert normalize.label_finish(name) == finish


@pytest.fixture
def approve(monkeypatch):
    """Approves synthetic labels for one test."""
    return lambda *labels: monkeypatch.setattr(normalize, 'APPROVED_LABELS', frozenset(labels))


def test_an_approved_label_joins_the_card_named_before_it_and_may_share_its_number(approve):
    approve(('label a',), ('label a', 'label b'))
    names = ['Synthetic Unit 30', 'Synthetic Unit 30 (Label A)', 'Synthetic Unit 30 (LABEL A)  (Label B)']
    result = normalise_group([product(name) for name in names])
    [identity] = result.identities
    assert (identity.identity_key, identity.display_name, len(identity.printings)) == ('synthetic unit 30', names[0], 3)
    assert result.review == () and [p.name for p in result.printings] == names  # the label stays in the card's own name


def test_an_approval_covers_exactly_the_labels_it_names(approve):
    approve(('label a',), ('label b', 'label a'))
    for name in ('Synthetic Unit 31 (Label A) (Label B)', 'Synthetic Unit 31 (Label B)', 'Synthetic (Label A) Unit 31',
                 'Synthetic (271) Unit 31 (Label A)', '(Label A)'):
        [kept] = normalise_group([product(name)]).printings
        assert kept.identity_key is None and FLAG_MARKER_GROUPING_PENDING in kept.flags, name


@pytest.mark.parametrize('names', [
    ['Synthetic Unit 32', 'Synthetic Unit 32'], ['Synthetic Unit 32 (Label A)', 'Synthetic Unit 32 (Label A)'],
    ['Synthetic Unit 32', 'Synthetic Unit 33 (Label A)'], ['Synthetic Unit 32', 'Synthetic Unit 32 (Alternate Art)'],
    ['Synthetic Unit 32', 'Synthetic Unit 32 (Label A)', 'Synthetic Unit 32 (Label Z)']])
def test_a_shared_number_still_holds_products_an_approved_label_does_not_tell_apart(approve, names):
    approve(('label a',))
    result = normalise_group([product(name) for name in names])
    assert all(FLAG_DUPLICATE_NUMBER_PENDING in p.flags for p in result.printings)


@pytest.mark.parametrize('difference,code', [({'text': 'Other rules.'}, FLAG_IDENTITY_TEXT_CONFLICT),
                                             ({'Might': '9'}, FLAG_PRINTING_DETAILS_DIFFER)])
def test_a_version_with_an_approved_label_that_conflicts_is_held_alone(approve, difference, code):
    approve(('label a',))
    base, alternate = product('Synthetic Unit 34'), product('Synthetic Unit 34 (Alternate Art)', number='001a/100')
    labelled = product('Synthetic Unit 34 (Label A)', **difference)
    result = normalise_group([base, alternate, labelled])
    printings = by_id(result)
    assert printings[labelled['productId']].flags == (code,) and printings[labelled['productId']].identity_key is None
    assert [len(i.printings) for i in result.identities] == [2] and codes(result) == [code]


def test_versions_with_approved_labels_and_no_plain_card_must_agree_with_each_other(approve):
    approve(('label a',), ('label b',))
    result = normalise_group([product('Synthetic Unit 35 (Label A)'), product('Synthetic Unit 35 (Label B)', text='Other.')])
    assert result.identities == () and codes(result) == [FLAG_IDENTITY_TEXT_CONFLICT]


def test_a_version_with_an_approved_label_needs_no_plain_card_in_its_set(approve):
    over = product('Synthetic Unit 36 (Label A)', number='101/100')
    assert normalise_group([over]).identities == ()
    approve(('label a',))
    assert [i.identity_key for i in normalise_group([over]).identities] == ['synthetic unit 36']
