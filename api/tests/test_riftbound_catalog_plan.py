"""Synthetic, DB-free planner acceptance cases."""
from dataclasses import replace
import hashlib
import json
from uuid import UUID

import pytest

from app.games.riftbound.catalog import plan
from app.games.riftbound.catalog.model import FLAGS, GroupSnapshot
from app.games.riftbound.catalog.normalize import normalise_group, SourceResponseError


def product(pid=9000001, number='001', gid=900, name=None, **fields):
    data = {'Number': number, 'Card Type': 'Unit', 'Description': 'Synthetic rules.', **fields}
    return {'productId': pid, 'groupId': gid, 'name': name or f'Synthetic Unit {pid - 9000000:02}',
            'extendedData': [{'name': k, 'value': v} for k, v in data.items()]}


def price(pid=9000001, finish='Foil'):
    return {'productId': pid, 'subTypeName': finish, 'market': 2.0}


def pull(products=None, prices=(), gid=900, quality='acceptable'):
    products = [product()] if products is None else products
    return plan.GroupPull(plan.GroupInfo(gid, f'Synthetic Set {gid}'), normalise_group(products, list(prices)),
                          quality, {'products': products, 'prices': list(prices)})


def empty():
    return plan.PreviousState({}, {}, {})


def previous(result):
    return plan.PreviousState(result.snapshots, {p.source_id: plan.ExistingPrinting(**{
        **{k: v for k, v in vars(p).items() if k != 'carried'},
        'printing_id': p.printing_id or UUID(int=int(p.source_id))}) for p in result.printings}, result.evidence)


def run(*pulls):
    return plan.plan_run(empty(), pulls)


def kinds(result):
    return {r.kind for r in result.reviews}


def test_first_acceptable_pull_and_alternate_art():
    result = run(pull([product(), product(9000002, '002', name='Synthetic Unit 01 (Alternate Art)'),
                       product(9000003, '003')], [price(), price(9000002, 'Normal')]))
    assert len(result.printings) == 3
    assert result.printings[0].identity_key == result.printings[1].identity_key
    assert [p.editions[0].descriptor for p in result.printings] == [
        {'finish': 'foil'}, {'finish': 'normal'}, plan.UNSPECIFIED]
    assert result.compared == 1 and not result.reviews
    assert result.printings[0].source_fingerprint == hashlib.sha256(json.dumps(
        product(), sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def test_same_number_in_two_groups():
    result = run(pull(), pull([product(9000002, gid=901)], gid=901))
    assert len(result.printings) == 2


def test_duplicate_number_holds_only_affected_products():
    result = run(pull([product(), product(9000002), product(9000003, '003')]))
    assert [p.source_id for p in result.printings] == ['9000003']
    assert kinds(result) == {'duplicate_number_pending'}
    assert not result.evidence.keys() & {'synthetic unit 01', 'synthetic unit 02'}


@pytest.mark.parametrize('known', [False, True])
def test_unknown_finish(known):
    result = run(pull(prices=[price(finish='Unknown')] + ([price()] if known else [])))
    assert kinds(result) == {'finish_policy_pending'}
    assert len(result.printings) == int(known)
    if known:
        assert result.printings[0].editions[0].descriptor == {'finish': 'foil'}


@pytest.mark.parametrize('flag', sorted(plan.PRODUCT_HOLD_FLAGS))
def test_each_product_hold_preserves_existing_rows_and_editions(flag):
    accepted = run(pull(prices=[price()]))
    old = previous(accepted)
    current = pull()
    p = replace(current.result.printings[0], flags=(flag,))
    current = replace(current, result=replace(current.result, printings=(p,)))
    result = plan.plan_run(old, [current])
    assert result.printings == (plan.PrintingRow(**vars(old.printings['9000001']), carried=True),)
    assert not result.evidence
    assert not run(current).printings


@pytest.mark.parametrize('variant,code', [
    ('scope', 'card_scope_pending'), ('details', 'printing_details_differ'),
    ('text', 'identity_text_conflict'), ('repeated', 'extended_field_repeated'),
    ('marker', 'marker_grouping_pending')])
def test_normalised_hold_reviews(variant, code):
    products = [product()]
    if variant == 'scope':
        products = [product(number=None)]
    elif variant in ('details', 'text'):
        products.append(product(9000002, '002', name='Synthetic Unit 01 (Alternate Art)',
                                **({'Might': '7'} if variant == 'details' else {'Description': 'Different rules.'})))
    elif variant == 'repeated':
        products[0]['extendedData'].append({'name': 'Number', 'value': '002'})
    else:
        products = [product(name='Synthetic Unit 01 (Unknown)')]
    result = run(pull(products))
    assert code in kinds(result)
    assert not result.printings


def test_token_new_and_existing():
    token = pull([product(**{'Card Type': 'Unit;Token'})])
    assert not run(token).printings and not run(token).reviews
    old = previous(run(pull(prices=[price()])))
    result = plan.plan_run(old, [token])
    assert result.printings[0].carried
    assert kinds(result) == {'card_scope_pending'}
    assert result.printings[0].editions == old.printings['9000001'].editions


def test_missing_and_existing_duplicate():
    old = previous(run(pull(prices=[price()])))
    missing = plan.plan_run(old, [pull([])])
    assert kinds(missing) == {'missing_from_source'} and missing.printings[0].carried
    assert missing.printings[0].editions == old.printings['9000001'].editions
    duplicate = plan.plan_run(old, [pull([product(), product(9000002)])])
    assert kinds(duplicate) == {'duplicate_number_pending'} and duplicate.printings[0].carried


def test_vanished_foil_price_keeps_only_known_foil():
    old = previous(run(pull(prices=[price()])))
    result = plan.plan_run(old, [pull()])
    assert {e.descriptor_key for e in result.printings[0].editions} == {
        plan.descriptor_key({'finish': 'foil'})}
    assert not result.printings[0].carried
    assert result.outcomes[0].written == 1 and result.outcomes[0].held_review == 0
    assert not result.reviews


def test_new_unpriced_card_gets_unspecified_finish():
    result = run(pull())
    assert [e.descriptor for e in result.printings[0].editions] == [plan.UNSPECIFIED]
    assert not result.printings[0].carried
    assert result.outcomes[0].written == 1 and result.outcomes[0].held_review == 0
    assert not result.reviews


def test_unclassified_source_finish_writes_no_edition_and_keeps_review():
    current = pull(prices=[price(finish='Unknown')])
    assert current.result.printings[0].editions[0].finish is None
    result = run(current)
    assert result.printings == ()
    assert result.outcomes[0].written == 0 and result.outcomes[0].held_review == 1
    assert kinds(result) == {'finish_policy_pending'}


def test_vanished_price_preserves_existing_foil_and_unspecified():
    both = plan.plan_run(previous(run(pull())), [pull(prices=[price()])])
    result = plan.plan_run(previous(both), [pull()])
    assert {e.descriptor_key for e in result.printings[0].editions} == {
        plan.descriptor_key({'finish': 'foil'}), plan.descriptor_key(plan.UNSPECIFIED)}
    assert result.printings[0].editions == both.printings[0].editions
    assert not result.printings[0].carried
    assert result.outcomes[0].written == 1 and result.outcomes[0].held_review == 0
    assert not result.reviews


def test_unspecified_then_foil_keeps_both():
    result = plan.plan_run(previous(run(pull())), [pull(prices=[price()])])
    assert len(result.printings[0].editions) == 2


@pytest.mark.parametrize('change', ['name', 'number', 'set_name'])
def test_display_change_keeps_old_display_and_identity(change):
    old = previous(run(pull()))
    current = pull([product(name='Synthetic Changed' if change == 'name' else None,
                            number='002' if change == 'number' else '001')])
    if change == 'set_name':
        current = replace(current, info=plan.GroupInfo(900, 'Changed'))
    result = plan.plan_run(old, [current])
    assert kinds(result) == {'display_change'}
    p, e = result.printings[0], old.printings['9000001']
    assert (p.display_name, p.identity_key, p.collector_number, p.set_name) == (
        e.display_name, e.identity_key, e.collector_number, e.set_name)


def test_moved_group():
    old = previous(run(pull(prices=[price()])))
    result = plan.plan_run(old, [pull([]), pull([product(gid=901)], gid=901)])
    assert kinds(result) == {'group_change', 'missing_from_source'}
    assert {p.source_id for p in result.printings} == {'9000001'}
    assert result.printings[0].carried and result.printings[0].group_id == 900
    assert {p.source_id: p.editions for p in result.printings} == {
        sid: p.editions for sid, p in old.printings.items()}


@pytest.mark.parametrize('status', ['pull_failed', 'pull_suspicious', 'quality_unknown', 'not_pulled'])
def test_each_noncompared_status_preserves_every_existing_row_and_edition(status):
    old = previous(run(pull(prices=[price(), price(finish='Normal')]), pull([product(9000002, gid=901)], gid=901)))
    current = pull(quality={'pull_suspicious': 'suspicious', 'quality_unknown': 'unknown'}.get(status, 'acceptable'))
    if status == 'pull_failed':
        current = replace(current, quality='suspicious', result=SourceResponseError('Synthetic failure'))
    result = plan.plan_run(old, [] if status == 'not_pulled' else [current])
    assert result.outcomes[0].status == status
    assert {p.source_id for p in result.printings} == {'9000001', '9000002'}
    assert {p.source_id: p.editions for p in result.printings} == {
        sid: p.editions for sid, p in old.printings.items()}
    assert all(p.carried for p in result.printings)
    assert not result.snapshots and not result.compared
    assert {r.kind for r in result.reviews} == {plan.GROUP_PULL_HELD}


@pytest.mark.parametrize('conflict', [False, True])
def test_cross_group_identity_evidence(conflict):
    a, b = pull(), pull([product(9000002, gid=901, name='Synthetic Unit 01',
                                Description='Changed.' if conflict else 'Synthetic rules.')], gid=901)
    result = run(a, b)
    assert len(result.printings) == (0 if conflict else 2)
    assert len(result.evidence) == (0 if conflict else 1)
    assert kinds(result) == ({'identity_text_conflict'} if conflict else set())
    assert result == run(b, a)
    old = previous(run(a))
    later = plan.plan_run(old, [b])
    assert len(later.printings) == (1 if conflict else 2)


def test_cross_group_duplicate_including_excluded():
    result = run(pull(), pull([product(gid=901, **{'Card Type': 'Token'})], gid=901))
    assert not result.printings and kinds(result) == {'duplicate_product_id'}


def test_held_missing_corrected_persists_evidence_only_when_written():
    day1 = run(pull([product(), product(9000002)]))
    assert not day1.printings and not day1.evidence
    day2 = plan.plan_run(previous(day1), [pull([])])
    assert not day2.printings and not day2.reviews and not day2.evidence
    day3 = plan.plan_run(previous(day2), [pull()])
    assert len(day3.printings) == 1 and len(day3.evidence) == 1


def test_manual_printing_and_content_digest():
    old = previous(run(pull()))
    e = replace(old.printings['9000001'], source_id=f'manual:{UUID(int=7)}', group_id=None)
    old = replace(old, printings={e.source_id: e, **old.printings})
    result = plan.plan_run(old, [pull([])])
    assert result.printings[-1] == plan.PrintingRow(**vars(e), carried=True)
    assert result.content_sha256 == plan.content_digest(reversed(result.printings))
    assert result.content_sha256 != plan.content_digest(result.printings[:-1])


def test_row_order():
    values = ['9', '10', '9000001', f'manual:{UUID(int=7)}']
    assert sorted(reversed(values), key=plan.row_order) == values
    for bad in ('abc', '', 'manual:bad'):
        with pytest.raises(ValueError):
            plan.row_order(bad)


def test_repeat_plan_is_idempotent():
    current = pull([product(), product(9000002), product(9000003, '003')])
    first = run(current)
    second = plan.plan_run(previous(first), [current])
    assert first.content_sha256 == second.content_sha256
    assert first.reviews == second.reviews
    assert plan.snapshot_to_json(first.snapshots[900]) == plan.snapshot_to_json(second.snapshots[900])


def test_snapshot_json_round_trip():
    result = run(pull(prices=[price(), price(finish='Unknown')]))
    snapshot = result.snapshots[900]
    assert all(not e.prices for p in snapshot.printings for e in p.editions)
    assert plan.snapshot_from_json(json.loads(json.dumps(plan.snapshot_to_json(snapshot)))) == snapshot


def test_quality_has_no_default():
    with pytest.raises(TypeError):
        plan.GroupPull(info=plan.GroupInfo(900, 'Synthetic'), result=None, raw={})


def test_duplicate_group_pull_is_refused():
    with pytest.raises(ValueError, match='duplicate'):
        run(pull(), pull())


def test_review_kinds_cover_every_flag():
    assert plan.REVIEW_KINDS == FLAGS + ('missing_from_source', 'group_change', 'display_change', 'duplicate_product_id', plan.GROUP_PULL_HELD)
    assert len(plan.REVIEW_KINDS) == 14


def test_a_rune_written_with_zeros_in_one_group_and_without_them_in_another_is_one_identity():
    zeros = {'Card Type': 'Rune', 'Energy Cost': '0', 'Power Cost': '0', 'Might': '0'}
    result = run(pull([product(name='Synthetic Rune', **zeros)]),
                 pull([product(9000002, gid=901, name='Synthetic Rune', **{'Card Type': 'Rune'})], gid=901))
    assert [p.identity_key for p in result.printings] == ['synthetic rune'] * 2 and not result.reviews


def test_existing_evidence_holds_only_conflicting_group():
    accepted = pull()
    old = previous(run(accepted))
    conflict = pull([product(9000002, gid=901, name='Synthetic Unit 01', Description='Changed.')], gid=901)
    result = plan.plan_run(old, [accepted, conflict])
    assert len(result.printings) == 1 and not result.printings[0].carried
    assert [(r.source_id, r.kind) for r in result.reviews] == [('9000002', 'identity_text_conflict')]


@pytest.mark.parametrize('reason', ['no_identity', 'no_finish', 'duplicate_product_id'])
def test_other_product_holds_keep_accepted_editions(reason):
    old = previous(run(pull(prices=[price()])))
    current = pull(prices=[price()])
    pulls = [current]
    if reason == 'duplicate_product_id':
        pulls.append(pull([product(gid=901)], gid=901))
    else:
        p = current.result.printings[0]
        p = replace(p, identity_key=None) if reason == 'no_identity' else replace(p, editions=())
        pulls = [replace(current, result=replace(current.result, printings=(p,)))]
    result = plan.plan_run(old, pulls)
    assert result.printings == (plan.PrintingRow(**vars(old.printings['9000001']), carried=True),)


def test_snapshot_round_trip_retains_price_observations():
    snapshot = GroupSnapshot(900, pull(prices=[price()]).result.printings)
    assert plan.snapshot_from_json(plan.snapshot_to_json(snapshot)) == snapshot



def test_rename_does_not_persist_evidence_for_unwritten_identity():
    old = previous(run(pull(prices=[price()])))
    renamed = pull([product(name='Synthetic Renamed', Description='Unaccepted rename rules.')])
    result = plan.plan_run(old, [renamed])
    assert {p.source_id for p in result.printings} == {'9000001'}
    assert result.printings[0].identity_key == old.printings['9000001'].identity_key
    assert kinds(result) == {'display_change'}
    assert result.evidence == {}
    assert all(p.identity_key != 'synthetic renamed' for p in result.printings)

    # Rebuild persisted state by retaining old evidence and applying only the emitted additions.
    after_rename = replace(previous(result), evidence={**old.evidence, **result.evidence})
    new_printing = pull([product(9000002, '002', name='Synthetic Renamed',
                                Description='Accepted new printing rules.')], [price(9000002)])
    later = plan.plan_run(after_rename, [new_printing])
    assert {p.source_id for p in later.printings} == {'9000001', '9000002'}
    written = next(p for p in later.printings if p.source_id == '9000002')
    assert not written.carried and written.identity_key == 'synthetic renamed'
    assert 'identity_text_conflict' not in kinds(later)
    assert set(later.evidence) == {written.identity_key}


def test_persisted_evidence_conflict_preserves_existing_printing_and_editions():
    old = previous(run(pull(prices=[price(), price(finish='Normal')])))
    conflict = pull([product(Description='Conflicting rules.')])
    result = plan.plan_run(old, [conflict])
    assert {p.source_id for p in result.printings} == {'9000001'}
    assert {p.source_id: p.editions for p in result.printings} == {
        sid: p.editions for sid, p in old.printings.items()}
    assert all(p.carried for p in result.printings)
    assert kinds(result) == {'identity_text_conflict'}
    assert not result.evidence


def test_same_run_evidence_conflict_preserves_existing_printings_and_editions():
    a = pull(prices=[price(), price(finish='Normal')])
    b = pull([product(9000002, gid=901, name='Synthetic Unit 01')], [price(9000002)], gid=901)
    old = replace(previous(run(a, b)), evidence={})
    conflicting_b = pull([product(9000002, gid=901, name='Synthetic Unit 01',
                                  Description='Conflicting rules.')], gid=901)
    result = plan.plan_run(old, [a, conflicting_b])
    assert {p.source_id for p in result.printings} == {'9000001', '9000002'}
    assert {p.source_id: p.editions for p in result.printings} == {
        sid: p.editions for sid, p in old.printings.items()}
    assert all(p.carried for p in result.printings)
    assert {(r.source_id, r.kind) for r in result.reviews} == {
        ('9000001', 'identity_text_conflict'), ('9000002', 'identity_text_conflict')}
    assert not result.evidence


@pytest.mark.parametrize('status', ['pull_failed','pull_suspicious','quality_unknown','not_pulled'])
def test_held_group_records_one_review_per_status(status):
    old = previous(run(pull()))
    current = replace(pull(), quality={'quality_unknown':'unknown'}.get(status,'suspicious'),
                      reasons=('fetch_failed',))
    if status == 'pull_failed': current = replace(current, result=None)
    result = plan.plan_run(old, [] if status=='not_pulled' else [current])
    assert len(result.reviews)==1
    review = result.reviews[0]
    reasons = [status] if status in ('quality_unknown','not_pulled') else ['fetch_failed']
    assert (review.source_id, review.kind, review.detail)==('group:900',plan.GROUP_PULL_HELD,', '.join(reasons))
    assert review.candidate == {'group_id':900,'status':status,'reasons':reasons}
    raw_sha = None if status=='not_pulled' else hashlib.sha256(json.dumps(current.raw,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    assert review.source_fingerprint == hashlib.sha256(json.dumps([status,reasons,raw_sha],sort_keys=True,separators=(',',':')).encode()).hexdigest()


def test_known_group_missing_from_pulls_is_held_not_pulled():
    old = previous(run(pull()))
    for state in (old, replace(old,snapshots={}), replace(old,printings={})):
        result=plan.plan_run(state,[])
        assert result.outcomes[0].status=='not_pulled'
        assert result.reviews[0].candidate['reasons']==['not_pulled']


def test_same_failure_same_fingerprint_and_new_evidence_new_fingerprint():
    a=replace(pull(),quality='suspicious',result=None,reasons=('fetch_failed',),raw={'error':'Synthetic A'})
    b=replace(a,raw={'error':'Synthetic B'})
    assert run(a).reviews==run(a).reviews
    assert run(a).reviews[0].source_fingerprint!=run(b).reviews[0].source_fingerprint


def test_review_order_puts_group_reviews_last():
    manual='manual:00000000-0000-0000-0000-000000000001'
    assert sorted(['group:10',manual,'10','group:9','9'],key=plan.review_order)==['9','10',manual,'group:9','group:10']
    with pytest.raises(ValueError): plan.row_order('group:900')
    with pytest.raises(ValueError): plan.review_order('group:bad')


def test_group_pull_reasons_default_is_empty_and_quality_still_required():
    assert pull().reasons==()
    with pytest.raises(TypeError): plan.GroupPull(info=pull().info,result=None,raw={})


@pytest.mark.parametrize('value_index',range(22))
def test_storage_violations_is_total(value_index):
    from test_riftbound_catalog_assess import MUTATIONS
    result=plan.storage_violations(None,MUTATIONS[value_index],None)
    assert isinstance(result,tuple) and result==tuple(sorted(set(result)))


def test_raw_bytes_is_total_and_escapes_nul_and_surrogates():
    from test_riftbound_catalog_assess import MUTATIONS
    for value in MUTATIONS:
        assert isinstance(plan.raw_bytes(value),bytes)
    assert plan.raw_bytes({'text':'a\x00\ud800'})==b'{"text":"a\\u0000\\ud800"}'
    assert plan.raw_bytes({'tuple':(1,)})==b'{"tuple":[1]}'


def test_plan_run_downgrades_hand_built_acceptable_pull_with_storage_violation():
    current=pull([product(name='a\x00b')])
    result=run(current)
    assert result.compared==0 and not result.printings
    assert result.reviews[0].kind==plan.GROUP_PULL_HELD
    assert 'invalid_text' in result.reviews[0].candidate['reasons']


@pytest.mark.parametrize('changes', [
    {'quality': 'bad'}, {'raw': []}, {'raw': None}, {'raw': {}}, {'raw': {'prices': []}},
    {'raw': {'products': []}}, {'result': None}, {'result': 'bad'},
    {'reasons': ('invalid_id',)}, {'reasons': ('a\x00b',)}, {'reasons': ('\ud800',)},
    {'reasons': ('unknown_reason',)}, {'reasons': ('invalid_value', 'invalid_id')},
    {'reasons': ('invalid_id', 'invalid_id')}, {'reasons': ['invalid_id']}, {'reasons': (1,)},
])
def test_group_pull_construction_precondition(changes):
    args = dict(vars(pull()))
    args.update(changes)
    with pytest.raises(ValueError):
        plan.GroupPull(**args)


def test_group_pull_hold_reason_contract():
    args = dict(vars(pull()))
    args.update(quality='suspicious', result=None, raw={})
    for reasons in (('invalid_value', 'invalid_id'), ('invalid_id', 'invalid_id'),
                    ('unknown_reason',), ('a\x00b',), ('\ud800',), [ 'invalid_id' ], (1,)):
        with pytest.raises(ValueError):
            plan.GroupPull(**{**args, 'reasons': reasons})
    assert plan.GroupPull(**{**args, 'reasons': ('invalid_id', 'invalid_value')}).quality == 'suspicious'


REMINDED = '[KEYWORD] <em>(You may pay 1 Resource.)</em> Draw 1.'


def loaded_before_945(products):
    """A catalog whose evidence is the hash of the exact rules text, as every load before #945 stored it."""
    old = previous(run(pull(products)))
    [group] = old.snapshots.values()
    return replace(old, evidence={p.identity_key: plan._evidence(p, plan.exact_rules_text) for p in group.printings})


def test_evidence_stored_before_945_is_restated_and_holds_nothing():
    products = [product(Description=REMINDED), product(9000002, '002', Description='Plain rules.')]
    old = loaded_before_945(products)
    other_set = pull([product(9000011, gid=901, name='Synthetic Unit 01', Description='Keyword Draw 1.')], gid=901)
    result = plan.plan_run(old, [pull(products), other_set])
    assert [p.source_id for p in result.printings if not p.carried] == ['9000001', '9000002', '9000011']
    assert not result.reviews
    assert result.evidence.keys() == {'synthetic unit 01'}  # plain text hashes the same, so it is not written again
    settled = replace(old, evidence={**old.evidence, **result.evidence}, snapshots=result.snapshots)
    assert not plan.plan_run(settled, [pull(products)]).evidence


def test_evidence_stored_before_945_is_restated_from_the_snapshot_of_a_group_not_pulled():
    old = loaded_before_945([product(Description=REMINDED)])
    other_set = pull([product(9000011, gid=901, name='Synthetic Unit 01', Description='Keyword Draw 1.')], gid=901)
    assert plan.plan_run(old, [other_set]).printings[1].source_id == '9000011'


def test_evidence_stored_before_945_still_holds_a_card_whose_rules_differ():
    old = loaded_before_945([product(Description=REMINDED)])
    result = plan.plan_run(old, [pull([product(Description=REMINDED.replace('Draw 1', 'Draw 2'))])])
    assert result.printings[0].carried and kinds(result) == {'identity_text_conflict'}
    lost = replace(old, snapshots={})  # the accepted text can't be found, so nothing vouches for the new one
    assert plan.plan_run(lost, [pull([product(Description='Keyword Draw 1.')])]).printings[0].carried


def test_a_sealed_product_is_neither_loaded_nor_held():
    pack = {**product(9000002, name='Synthetic Booster Pack'), 'extendedData': []}
    result = run(pull([product(), pack], [price(9000002)]))
    assert [p.source_id for p in result.printings] == ['9000001'] and not result.reviews
    assert (result.outcomes[0].written, result.outcomes[0].held_review) == (1, 0)


def test_a_loaded_card_whose_data_disappears_is_kept_and_reviewed():
    old = previous(run(pull(prices=[price()])))
    result = plan.plan_run(old, [pull([{**product(), 'extendedData': []}], [price()])])
    assert result.printings[0].carried
    [review] = result.reviews
    assert (review.kind, review.detail) == ('card_scope_pending', 'previously accepted product is now excluded as a sealed product')


def test_every_held_card_is_listed_once_with_its_reasons_in_order():
    products = [product(), product(9000002, name='Synthetic Unit 02 (Mystery Art)'), product(9000003, None),
                product(9000004, '004'), product(9000005, '005', name='Synthetic Unit 04 (Alternate Art)', Description='Other.'),
                product(9000006, '006')]
    result = run(pull(products, [price(9000006, 'Mystery')]))
    assert [(c.source_id, c.group_id, c.reasons) for c in result.held] == [
        ('9000001', 900, ('duplicate_number_pending',)),
        ('9000002', 900, ('marker_grouping_pending', 'duplicate_number_pending')),
        ('9000003', 900, ('card_scope_pending',)),
        ('9000004', 900, ('identity_text_conflict',)), ('9000005', 900, ('identity_text_conflict',)),
        ('9000006', 900, ('finish_policy_pending',))]
    assert len(result.held) == sum(o.held_review for o in result.outcomes) and not result.printings


def test_a_card_held_by_the_rest_of_the_catalog_has_its_reason():
    old = previous(run(pull(prices=[price()])))
    [moved] = plan.plan_run(old, [pull([product(gid=901)], [price()], gid=901)]).held
    assert moved.reasons == ('group_change',)
    twice = run(pull(), pull([product(gid=901)], gid=901)).held
    assert [(c.group_id, c.reasons) for c in twice] == [(900, ('duplicate_product_id',)), (901, ('duplicate_product_id',))]
    [conflict] = plan.plan_run(old, [pull([product(Description='Changed rules.')], [price()])]).held
    assert conflict.reasons == ('identity_text_conflict',)
    assert set(plan.HOLD_REASONS) >= plan.PRODUCT_HOLD_FLAGS
