"""Riftbound's market prices, stored from the same TCGCSV answers as the Catalog (#1006, ADR 0030).

job.py calls `store` after the Catalog has committed. Rows are upserted and never deleted, so whatever this step refuses
keeps the price it had. The amount is the market price: low and mid never stand in for it.
"""
from dataclasses import dataclass
from decimal import Decimal
from typing import Collection, Mapping, Optional, Tuple

from .normalize import FINISH_BY_SUBTYPE, results
from .plan import RunPlan

MAX_AMOUNT = Decimal(10) ** 12  # numeric(18,6)
MAX_FRACTION_DIGITS = 6
NULL_GUARD_FLOOR = 4  # fewer stored prices than this can all go missing on an ordinary day
PARTIAL_FLOOR = 4  # fewer than this can stop being listed on an ordinary day, even in a small group
MAX_LISTED = 10
REFUSED = 'refused'

Key = Tuple[str, str]  # (catalog_printing.source_id, the finish the source names)


@dataclass(frozen=True)
class GroupPrices:
    """One accepted group's price rows. `said` holds every different outcome its rows give a key: an amount, None for a
    product listed without a market price, or REFUSED."""
    listed: frozenset[str]   # the products in its /products answer
    said: Mapping[Key, frozenset]
    unknown: Tuple[str, ...]  # the product of each row whose finish is neither Normal nor Foil

    @property
    def has_amount(self):
        """Whether a row gives an amount that could be stored. One that another row contradicts can't be."""
        return any(len(outcomes) == 1 and outcomes.isdisjoint({None, REFUSED}) for outcomes in self.said.values())

    @property
    def unread(self):
        """The products whose prices this answer should have given and didn't, when it gives no amount at all. A row that says
        "no market price" is an answer, so it is no excuse for the refused and contradictory rows beside it."""
        if self.has_amount:
            return frozenset()
        if not self.said and not self.unknown:
            return self.listed
        return frozenset({product for (product, _), outcomes in self.said.items()
                          if REFUSED in outcomes or len(outcomes) > 1} | {*self.unknown})


@dataclass(frozen=True)
class Decision:
    writes: Mapping[Key, Optional[Decimal]]
    lines: Tuple[str, ...]    # what the job prints
    not_stored: Optional[str]  # says so when the prices of a whole group, or of the whole run, are left out


def read_amount(row):
    """The row's market price, None when it has none, or REFUSED. A row without the field is refused, so a field the source
    renames can't erase prices."""
    value = row.get('marketPrice', REFUSED)
    if value is None:
        return None
    if type(value) not in (int, float):
        return REFUSED
    amount = Decimal(str(value))
    if not amount.is_finite() or not 0 <= amount < MAX_AMOUNT:
        return REFUSED
    if amount.normalize().as_tuple().exponent < -MAX_FRACTION_DIGITS:
        return REFUSED
    return amount or None


def read_group(pull):
    said, unknown = {}, []
    for row in results(pull.raw['prices'], 'prices'):
        product = str(row['productId'])
        if finish := FINISH_BY_SUBTYPE.get(row.get('subTypeName')):
            said.setdefault((product, finish), set()).add(read_amount(row))
        else:
            unknown.append(product)
    return GroupPrices(frozenset(str(p['productId']) for p in results(pull.raw['products'], 'products')),
                       {key: frozenset(outcomes) for key, outcomes in said.items()}, tuple(unknown))


def shortened(items):
    """Each item is an id, or a product id and a finish."""
    items = sorted({str(item) for item in items}, key=lambda item: (int(item.split()[0]), item))
    more = f' and {len(items) - MAX_LISTED} more' if len(items) > MAX_LISTED else ''
    return ', '.join(items[:MAX_LISTED]) + more


def named(key):
    return f'{key[0]} {key[1].capitalize()}'


def held_back(gid, groups, priced, exempt, gone):
    """(the keys whose stored prices this group's answer must not change, why), or None when the answer can be used."""
    group = groups[gid]
    guarded = {key for key in group.said if key[0] not in exempt}
    had = guarded.intersection(priced)
    if len(had) >= NULL_GUARD_FLOOR and len(lost := had & gone) * 2 > len(had):
        listing = {next(other for other in (gid, *sorted(groups)) if product in groups[other].listed) for product, _ in lost}
        options = ' '.join(f'--accept-missing-prices {other}' for other in sorted(listing))
        return guarded, (f'{len(lost)} of {len(had)} would become empty. '
                         f'If those prices are really gone, run the job once with {options}')
    # Another group's answer speaks for a product that both list.
    elsewhere = {product for other in groups if other != gid
                 for (product, _), outcomes in groups[other].said.items() if len(outcomes) == 1 and REFUSED not in outcomes}
    if unread := {key for key in priced if key[0] in group.unread - elsewhere}:
        return unread.union(group.said), f'no price in its answer could be read, and {len(unread)} are stored'
    return None


def no_longer_listed(groups, back, priced, dropped, plan):
    """(the `dropped` keys to report, a line for each group whose answer may be partial). A key counts only when every group
    that should have it gave a whole answer, so a gap in one answer isn't reported as prices the source stopped listing.
    Nothing says which group had a sealed product or a token that is gone. No collector sees its price, so it is left out."""
    homes = {}
    for product, gid in [*((card.source_id, card.group_id) for card in plan.printings if card.group_id is not None),
                         *((str(card.key.product_id), gid) for gid, group in plan.snapshots.items() for card in group.printings),
                         *((product, gid) for gid, group in groups.items() for product in group.listed)]:
        homes.setdefault(product, set()).add(gid)
    whole, lines = set(), []
    for gid in sorted(groups.keys() - back.keys()):
        had = {key for key in priced if gid in homes.get(key[0], ())}
        lost = had & dropped
        if len(lost) >= PARTIAL_FLOOR and len(lost) * 10 > len(had):
            lines.append(f'group {gid} is missing {len(lost)} stored prices (products {shortened(map(named, lost))}). The answer '
                         'may be partial, so they are kept and not counted as no longer listed')
        else:
            whole.add(gid)
    return {key for key in dropped if key[0] in homes and homes[key[0]] <= whole}, lines


def decide(groups: Mapping[int, GroupPrices], priced: Collection[Key], missing_ok: Collection[int], plan: RunPlan) -> Decision:
    """What to write. `priced` has the keys with a stored market price, `missing_ok` the groups whose missing prices the
    owner accepts, for each of their products in any group."""
    exempt = {product for gid in missing_ok if gid in groups for product in groups[gid].listed}
    said = {}
    for group in groups.values():
        for key, outcomes in group.said.items():
            said.setdefault(key, set()).update(outcomes)
    # A stored price goes only when every row for it says so. A card that no group lists any more keeps its last one.
    listed = {product for group in groups.values() for product in group.listed}
    emptied = {key for key in priced if said.get(key) == {None}}
    delisted = {key for key in emptied if key[0] not in listed}
    # No amount anywhere is a fault in the source: its nulls aren't believed either, and no group's option can help.
    nothing = not any(group.has_amount for group in groups.values())
    back = {} if nothing else {
        gid: found for gid in sorted(groups) if (found := held_back(gid, groups, priced, exempt, emptied - delisted))}
    kept = {key for keys, _ in back.values() for key in keys} | delisted
    writes = {} if nothing else {key: next(iter(outcomes)) for key, outcomes in said.items()
                                 if len(outcomes) == 1 and REFUSED not in outcomes and key not in kept}
    # The line for unknown finishes names those products already, and their finish may only have a new name.
    unknown = {product for group in groups.values() for product in group.unknown}
    dropped = {key for key in priced if (key not in said or key in delisted) and key[0] not in unknown}
    gone, partial = ((), ()) if nothing else no_longer_listed(groups, back, priced, dropped, plan)

    empty = sum(amount is None for amount in writes.values())
    lines = [f'prices: {len(writes) - empty} stored, {empty} listed with no market price']
    if gone:
        lines.append('prices kept, because the source no longer lists them: '
                     f'{len(gone)} (products {shortened(map(named, gone))})')
    for what, products in (
            ('refused, because the amount is not a price',
             [key[0] for key, outcomes in said.items() if outcomes == {REFUSED}]),
            ('refused, because the source gives different ones',
             [key[0] for key, outcomes in said.items() if len(outcomes) > 1]),
            ('skipped, because the finish is unknown', [product for group in groups.values() for product in group.unknown])):
        if products:
            lines.append(f'prices {what}: {len(products)} (products {shortened(products)})')
    lines += [f"group {gid} is held, or TCGCSV doesn't list it, so --accept-missing-prices {gid} changed nothing"
              for gid in sorted(set(missing_ok) - groups.keys())]
    lines += partial
    lines += [f'group {gid} keeps its stored prices: {why}' for gid, (_, why) in back.items()]
    not_stored = None
    if nothing:
        not_stored = 'the prices were not stored: none of them could be read'
    elif back:
        not_stored = f'the prices of {"group" if len(back) == 1 else "groups"} {shortened(back)} were not stored'
    return Decision(writes, tuple(lines), not_stored)


def store(conn, pulls, plan: RunPlan, published, missing_ok) -> Decision:
    """Store the prices of the groups the Catalog load accepted (`plan.snapshots`) in one transaction. The publish time moves
    on only when no group's prices were left out, so the next run tries again and reports it again."""
    groups = {pull.info.group_id: read_group(pull) for pull in pulls if pull.info.group_id in plan.snapshots}
    with conn.transaction(), conn.cursor() as cur:
        priced = {(row['source_id'], row['finish']) for row in cur.execute(
            'SELECT source_id,finish FROM riftbound_price WHERE market_price IS NOT NULL')}
        decision = decide(groups, priced, missing_ok, plan)
        cur.executemany('''INSERT INTO riftbound_price(source_id,finish,market_price,seen_at,source_updated_at)
            VALUES (%s,%s,%s,now(),%s) ON CONFLICT (source_id,finish) DO UPDATE SET market_price=excluded.market_price,
            seen_at=excluded.seen_at,source_updated_at=excluded.source_updated_at''',
                        [(*key, amount, published) for key, amount in decision.writes.items()])
        if decision.not_stored is None:
            # A missing row means prices are off, and a load must not turn them on.
            cur.execute('''INSERT INTO riftbound_price_state(source_updated_at,enabled) VALUES (%s,false)
                ON CONFLICT (singleton) DO UPDATE SET source_updated_at=excluded.source_updated_at''', (published,))
    return decision
