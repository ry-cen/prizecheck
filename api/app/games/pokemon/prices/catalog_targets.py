"""Reviewed Live and Marketplace target state for catalog Printings and Editions.

Source data supplies candidates, never approvals. Rules live in code as versioned
registries; a database row records which version the maintainer activated and the
digest of the code that was approved. A rule whose version or digest no longer matches
is treated as inactive, so changed code cannot silently approve anything.

Imports may re-verify changed rule mappings when no collector reported the Edition.
Other contradicted mappings and Live identities become quarantined or suspended;
imports never lift an existing quarantine or suspension (ADR 0025). Everything here runs inside
the caller's transaction after ``catalog_begin_correction()`` has taken the clock.
"""
import hashlib
import inspect
import json
import re
import unicodedata
from collections import Counter
from dataclasses import asdict, dataclass, replace

from ..catalog.settlement_audit import record_settlement


def number_key(number):
    """The comparison key of a card number: trimmed, uppercase, any "/total" dropped and the leading zeros of the first
    digit run removed (DP05 -> DP5, SWSH001 -> SWSH1, 001 -> 1, XY01 -> XY1; 000 -> 0). None for a missing number.
    tcgplayer_product.number_key is filled with it, and matching rule v4 (design section 4.4) must use the same function."""
    if number is None:
        return None
    text = unicodedata.normalize("NFC", str(number)).strip().split("/", 1)[0].strip().upper()
    if not text:
        return None
    return re.sub(r"\d+", lambda run: run.group().lstrip("0") or "0", text, count=1)



LIVE = "live_derivation"
MATCHING = "marketplace_matching"
UNSPECIFIED_LABEL = "Unspecified Variant"
IDENTITY_REVIEW_KINDS = ("name_change", "reference_change", "variant_ambiguity")


def canonical(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def fingerprint(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def normalized_name(value: str) -> str:
    return " ".join(unicodedata.normalize("NFC", value).split())


def is_unspecified(descriptor) -> bool:
    return isinstance(descriptor, dict) and descriptor.get("label") == UNSPECIFIED_LABEL


# ---------------------------------------------------------------- rules


@dataclass(frozen=True)
class Failure:
    reason: str


class LiveRulesV1:
    """Deterministic Live identity {category, name, set_code, number}.

    Two reviewed paths feed it. A maintainer supplies per-Printing inputs, or an
    uncontested Printing is qualified from its source export candidate through the
    reviewed set table. The table ships empty: no Live set code is evidenced in this
    repository, and codes are never guessed from ``tcgOnline`` or invented.

    Changing this class, its table or the helpers below changes ``code_digest``, and a changed
    digest deactivates the approved rule (every eligible Printing the next import touches
    would be suspended as ``no_active_rule``). A new set code therefore ships as a new
    ``LiveRulesV2`` registered next to V1 and activated by a maintainer; it is never an edit
    of V1. ``test_registered_rule_digests_are_pinned`` fails on any unplanned change.
    """
    CATEGORIES = frozenset(("Pokemon", "Trainer", "Energy"))
    SET_CODES: dict = {}
    SET_CODE = re.compile(r"^[A-Z0-9-]{1,10}$")
    NUMBER = re.compile(r"^[A-Za-z0-9-]{1,20}$")

    @classmethod
    def table(cls):
        return {"categories": sorted(cls.CATEGORIES), "set_codes": dict(cls.SET_CODES)}

    @classmethod
    def _identity(cls, category, name, set_code, number):
        if not isinstance(category, str) or category not in cls.CATEGORIES:
            return Failure("missing_input")
        if not isinstance(name, str) or not normalized_name(name):
            return Failure("missing_input")
        if not isinstance(set_code, str) or not cls.SET_CODE.fullmatch(set_code):
            return Failure("missing_input")
        if isinstance(number, int) and not isinstance(number, bool):
            number = str(number)
        number = number.strip() if isinstance(number, str) else ""
        if not cls.NUMBER.fullmatch(number):
            return Failure("missing_input")
        return {"category": category, "name": normalized_name(name), "set_code": set_code, "number": number}

    @classmethod
    def projection(cls, export):
        """The source fields ``derive_source`` reads. Only a change here may close an eligible Printing."""
        if not isinstance(export, dict):
            return {}
        source_set = export.get("set")
        return {"category": export.get("category"), "name": export.get("name"), "localId": export.get("localId"),
                "set_id": source_set.get("id") if isinstance(source_set, dict) else None}

    @classmethod
    def derive_reviewed(cls, inputs):
        if not isinstance(inputs, dict):
            return Failure("missing_input")
        return cls._identity(inputs.get("category"), inputs.get("name"), inputs.get("set_code"), inputs.get("collector_number"))

    @classmethod
    def derive_source(cls, export, display=None):
        if not isinstance(export, dict) or not export:
            return Failure("missing_input")
        source_set = export.get("set")
        set_id = source_set.get("id") if isinstance(source_set, dict) else None
        category, name, number = export.get("category"), export.get("name"), export.get("localId")
        base = cls._identity(category, name, "X", number)  # validates everything except the set code
        if isinstance(base, Failure) or not isinstance(set_id, str) or not set_id:
            return Failure("missing_input")
        code = cls.SET_CODES.get(set_id)
        if code is None:
            return Failure("rule_uncovered")
        if display is not None and (normalized_name(name) != display["display_name"] or str(number).strip() != display["collector_number"]
                                    or set_id != display["set_id"]):
            return Failure("conflicting_input")  # The source no longer describes the established Printing.
        return cls._identity(category, name, code, number)


class MatchingRulesV1:
    """Marketplace matching: product identity and quote variant are separate checks.

    Product check: the source variant corresponds exactly (``source_candidate``), the
    source set, collector number and name equal the established display, and exactly one
    TCGplayer product ID exists in that variant's block that no other Printing's verified
    Edition already holds. Variant check: a reviewed finish table names exactly one quote
    variant key inside the same block. Equal names or prices never pass.
    """
    VARIANT_KEYS = {"normal": "normal", "reverse": "reverse-holofoil", "holo": "holofoil"}
    BLOCK_METADATA = frozenset(("unit", "updated"))

    @classmethod
    def table(cls):
        return {"variant_keys": dict(cls.VARIANT_KEYS)}

    @classmethod
    def products(cls, lookup):
        """(problem|None, {variant key: product id}) for the candidate's TCGplayer block."""
        pricing = lookup.get("pricing") if isinstance(lookup, dict) else None
        block = pricing.get("tcgplayer") if isinstance(pricing, dict) else None
        if not isinstance(block, dict):
            return "no_product", {}
        found = {key: value["productId"] for key, value in block.items()
                 if key not in cls.BLOCK_METADATA and isinstance(value, dict) and "productId" in value}
        if not found:
            return "no_product", {}
        if len(found) != 1 or any(isinstance(value, bool) or not isinstance(value, int) or value < 1 for value in found.values()):
            return "conflict", found
        third_party = lookup.get("thirdParty")
        listed = third_party.get("tcgplayer") if isinstance(third_party, dict) else None
        if listed is not None and listed != next(iter(found.values())):
            return "conflict", found
        return None, found

    @classmethod
    def projection(cls, correspondence, lookup):
        """The candidate inputs ``evaluate`` reads: correspondence, the TCGplayer product IDs by variant key and thirdParty.tcgplayer.

        Other lookup identifiers (a Cardmarket ID, a variant ID) are enrichment: they never close a verified mapping.
        """
        pricing = lookup.get("pricing") if isinstance(lookup, dict) else None
        block = pricing.get("tcgplayer") if isinstance(pricing, dict) else None
        products = ({key: value["productId"] for key, value in block.items()
                     if key not in cls.BLOCK_METADATA and isinstance(value, dict) and "productId" in value}
                    if isinstance(block, dict) else {})
        third_party = lookup.get("thirdParty") if isinstance(lookup, dict) else None
        return {"correspondence": correspondence, "products": products,
                "third_party_tcgplayer": third_party.get("tcgplayer") if isinstance(third_party, dict) else None}

    @classmethod
    def variant(cls, descriptor, key):
        keys = set(descriptor)
        finish = descriptor.get("type", descriptor.get("finish"))
        if not (keys & {"type", "finish"}) or keys - {"type", "finish", "size"} or ("type" in keys and "finish" in keys):
            return None
        if descriptor.get("size", "standard") != "standard":
            return None
        return key if cls.VARIANT_KEYS.get(finish) == key else None

    @classmethod
    def evaluate(cls, facts, verified_elsewhere):
        """-> (product_id, quote_variant|None) or Failure(reason)."""
        if (facts["correspondence"] != "source_candidate" or is_unspecified(facts["descriptor"])
                or facts["source"] != "tcgdex" or not facts["source_id"]):
            return Failure("not_established")
        record, display = facts["source_record"], facts["display"]
        source_set = record.get("set") if isinstance(record, dict) else None
        if (not display or not isinstance(source_set, dict) or source_set.get("id") != display["set_id"]
                or str(record.get("localId")) != display["collector_number"]
                or not isinstance(record.get("name"), str) or normalized_name(record["name"]) != display["display_name"]):
            return Failure("physical_mismatch")
        problem, found = cls.products(facts["lookup"])
        if problem:
            return Failure(problem)
        [(key, product)] = found.items()
        variant = cls.variant(facts["descriptor"], key)
        if verified_elsewhere(product, variant):
            return Failure("duplicate")
        return product, variant


class MatchingRulesV2(MatchingRulesV1):
    """V1, read through the reviewed finish table when a variant block lists several products.

    TCGdex repeats the card's whole TCGplayer block, one entry per finish key, inside every variant. V1 refuses any
    block with more than one product. V2 keeps only the entry the finish table names for this Edition's descriptor and
    then applies every V1 check to it, the thirdParty ID included. A descriptor the table does not cover, or a block
    without that key, is left as it is, so V1's checks still fail it.
    """

    @classmethod
    def finish_key(cls, descriptor):
        return next((key for key in cls.VARIANT_KEYS.values() if cls.variant(descriptor, key) == key), None)

    @classmethod
    def narrow(cls, lookup, key):
        """``lookup`` with its TCGplayer block cut to ``key`` and the block metadata, when the block lists several products."""
        pricing = lookup.get("pricing") if isinstance(lookup, dict) else None
        block = pricing.get("tcgplayer") if isinstance(pricing, dict) else None
        if key is None or not isinstance(block, dict) or not isinstance(block.get(key), dict):
            return lookup
        if sum(1 for name, value in block.items()
               if name not in cls.BLOCK_METADATA and isinstance(value, dict) and "productId" in value) < 2:
            return lookup
        kept = {name: value for name, value in block.items() if name == key or name in cls.BLOCK_METADATA}
        return {**lookup, "pricing": {**pricing, "tcgplayer": kept}}

    @classmethod
    def evaluate(cls, facts, verified_elsewhere):
        lookup = cls.narrow(facts["lookup"], cls.finish_key(facts["descriptor"]))
        return super().evaluate({**facts, "lookup": lookup}, verified_elsewhere)


class MatchingRulesV3(MatchingRulesV2):
    """V2, with the variant's lookup identity set aside before the finish is read.

    TCGdex lists a variant's ``thirdParty`` IDs inside the variant itself, so they reach the Edition descriptor. V1 and
    V2 read any key beyond type/finish/size as an extra facet, so those descriptors named no finish and never matched.
    V3 drops ``thirdParty`` from the descriptor only; the lookup's own ``thirdParty.tcgplayer`` is still checked against
    the selected product.

    TCGdex also often keeps the card's TCGplayer block on the card instead of inside each variant. ``borrowed_block``
    decides when a variant without a block of its own reads the card's; the import and the price fetch both ask it.
    """
    LOOKUP_KEYS = frozenset(("thirdParty",))

    @classmethod
    def plain(cls, descriptor):
        if not isinstance(descriptor, dict):
            return descriptor
        return {key: value for key, value in descriptor.items() if key not in cls.LOOKUP_KEYS}

    @classmethod
    def borrowed_block(cls, card_pricing, descriptor, sibling_descriptors):
        """The card's TCGplayer block for a variant that lists none, or None.

        Only for a plain finish the finish table covers, when the card's block has a product for that finish and no
        sibling variant reads as the same finish once ``thirdParty`` is set aside: two such siblings would otherwise
        contend for one entry, and which one won would depend on row order. Every other variant borrows nothing.
        """
        block = card_pricing.get("tcgplayer") if isinstance(card_pricing, dict) else None
        plain = cls.plain(descriptor)
        key = cls.finish_key(plain) if isinstance(plain, dict) else None
        if not isinstance(block, dict) or key is None or not isinstance(block.get(key), dict) or "productId" not in block[key]:
            return None
        if [cls.plain(sibling) for sibling in sibling_descriptors].count(plain) != 1:
            return None
        return block

    @classmethod
    def evaluate(cls, facts, verified_elsewhere):
        return super().evaluate({**facts, "descriptor": cls.plain(facts["descriptor"])}, verified_elsewhere)


class MatchingRulesV4(MatchingRulesV3):
    """V3, then two more reviewed product sources, both behind every V1 physical check.

    1. The variant's own TCGdex ``thirdParty.tcgplayer`` ID, when V3 finds no product in the priced block (the block is
       absent or lists none). V3's ``conflict`` outcomes are never overridden.
    2. The reviewed Black Star promo path, only for a Printing with no TCGdex product ID anywhere whose set is in
       ``TCGPLAYER_GROUPS``: the TCGCSV group's products on the card's number, accepted when exactly one has a name that
       equals the card's name once one trailing number qualifier is removed. Only an Edition without a special facet
       (a stamp other than 1st Edition, foil, another subtype or size) takes it. Everything else stays ``no_product``.

    New sets or changes to the name rule ship as a later rule version, never as an edit of this class.
    """
    TCGPLAYER_GROUPS = {"basep": 1418, "np": 1423, "dpp": 1421, "hgssp": 1453, "bwp": 1407, "xyp": 1451, "smp": 1861,
                        "swshp": 2545, "svp": 22872, "mep": 24451}
    FIRST_EDITION = "1st-edition"
    PLAIN_FACETS = frozenset(("type", "finish", "size", "subtype", "stamp"))
    PAREN_QUALIFIER = re.compile(r" \(([^()]+)\)$")

    @classmethod
    def table(cls):
        # number_key (above, in this module) fills tcgplayer_product.number_key; its source is part of the approved rule.
        return {**super().table(), "tcgplayer_groups": dict(cls.TCGPLAYER_GROUPS), "number_key": _source(number_key)}

    @classmethod
    def number_key(cls, number):
        return number_key(number)

    @staticmethod
    def fold(text):
        return " ".join(unicodedata.normalize("NFC", text).split()).casefold()

    @classmethod
    def match_name(cls, product_name, number):
        """The product name, folded, minus one trailing " - <n>" or " (<n>)" qualifier naming this card's own number."""
        name, own = cls.fold(product_name), cls.number_key(number)
        head, dash, tail = name.rpartition(" - ")
        if dash and own is not None and not re.search(r"[()\[\]]", tail) and cls.number_key(tail) == own:
            return head.rstrip()
        found = cls.PAREN_QUALIFIER.search(name)
        if found and own is not None and cls.number_key(found.group(1)) == own:
            return name[:found.start()].rstrip()
        return name

    @classmethod
    def listed_product(cls, lookup):
        third_party = lookup.get("thirdParty") if isinstance(lookup, dict) else None
        return third_party.get("tcgplayer") if isinstance(third_party, dict) else None

    @classmethod
    def has_tcgdex_id(cls, lookup):
        return bool(cls.products(lookup)[1]) or cls.listed_product(lookup) is not None

    @classmethod
    def record_has_tcgdex_id(cls, record):
        """Whether the card record names a TCGplayer product anywhere: the card's own block or any variant's."""
        if not isinstance(record, dict):
            return False
        detailed = record.get("variants_detailed")
        return cls.has_tcgdex_id(record) or (isinstance(detailed, list) and any(cls.has_tcgdex_id(item) for item in detailed))

    @classmethod
    def matched_by_number(cls, facts):
        """Whether the card-number path is what can name this Edition's product: the Printing has no TCGdex ID anywhere
        (not on this variant, nor on the card or a sibling variant)."""
        display = facts.get("display")
        return (bool(display) and display["set_id"] in cls.TCGPLAYER_GROUPS and not cls.has_tcgdex_id(facts["lookup"])
                and not cls.record_has_tcgdex_id(facts.get("source_record")))

    @classmethod
    def special(cls, descriptor):
        plain = cls.plain(descriptor)
        stamps = plain.get("stamp") or []
        return (bool(set(plain) - cls.PLAIN_FACETS) or plain.get("size", "standard") != "standard"
                or plain.get("subtype") not in (None, "unlimited", "shadowless")
                or not isinstance(stamps, list) or any(stamp != cls.FIRST_EDITION for stamp in stamps))

    @classmethod
    def promo_product(cls, facts):
        """The one TCGCSV product on the card's number whose name equals the card's, or None."""
        if cls.special(facts["descriptor"]):
            return None
        display = facts["display"]
        wanted = cls.fold(display["display_name"])
        exact = {candidate["product_id"] for candidate in facts.get("tcgplayer_candidates") or ()
                 if cls.match_name(candidate["name"], display["collector_number"]) == wanted}
        return next(iter(exact)) if len(exact) == 1 else None

    @classmethod
    def evaluate(cls, facts, verified_elsewhere):
        result = super().evaluate(facts, verified_elsewhere)
        if not (isinstance(result, Failure) and result.reason == "no_product"):
            return result
        listed = cls.listed_product(facts["lookup"])
        if type(listed) is int and 1 <= listed <= 2**31 - 1:
            product = listed
        elif cls.matched_by_number(facts):
            product = cls.promo_product(facts)
        else:
            product = None
        if product is None:
            return result
        variant = cls.finish_key(cls.plain(facts["descriptor"]))
        return Failure("duplicate") if verified_elsewhere(product, variant) else (product, variant)


class MatchingRulesV5(MatchingRulesV4):
    """V4, then three more reviewed product sources, each tried only after V4 and behind every V1 physical check.

    1. ``card_product``: the card's own TCGdex ``thirdParty.tcgplayer`` ID, for a plain Edition whose variant names no
       TCGdex ID (V4 returned ``no_product``). Special Editions stay unverified.
    2. ``shared_block_product``: V4 returned ``conflict`` only because one product is listed under several block keys
       (1st-edition/unlimited, the holofoil pairs, normal/reverse-holofoil) and that product is the variant's own
       ``thirdParty.tcgplayer``. Any other conflict, special Editions included, stands.
    3. The reviewed set path, extended with the 30th Celebration sets. ``30th`` uses V4's number and exact-name path;
       ``30th-c`` numbers its products by their original set, so it matches on the card's name alone, only when exactly
       one numbered product has that name and no other Printing in the set shares it.

    New sets or changes to these rules ship as a later rule version, never as an edit of this class.
    """
    TCGPLAYER_GROUPS = {**MatchingRulesV4.TCGPLAYER_GROUPS, "30th": 24722, "30th-c": 24837}
    NAME_ONLY_SETS = frozenset({"30th-c"})
    MAX_PRODUCT = 2**31 - 1
    FINISH_KEYS = {"holo": frozenset(("holofoil", "1st-edition-holofoil", "unlimited-holofoil")),
                   "normal": frozenset(("normal", "1st-edition", "unlimited")), "reverse": frozenset(("reverse-holofoil",))}

    @classmethod
    def table(cls):
        # The set-path readers and the projection are not rule classes, so their source is part of the approved rule.
        return {**super().table(), "name_only_sets": sorted(cls.NAME_ONLY_SETS), "set_path_facts": _source(set_path_facts),
                "tcgplayer_candidates": _source(tcgplayer_candidates), "rule_projection": _source(rule_projection)}

    @classmethod
    def usable_product(cls, value):
        return type(value) is int and 1 <= value <= cls.MAX_PRODUCT

    @classmethod
    def card_product(cls, facts):
        """The card-level TCGdex TCGplayer ID for a plain Edition whose own lookup names no TCGdex ID, or None."""
        if cls.has_tcgdex_id(facts["lookup"]) or not isinstance(facts["descriptor"], dict) or cls.special(facts["descriptor"]):
            return None
        record = facts.get("source_record")
        detailed = record.get("variants_detailed") if isinstance(record, dict) else None
        if isinstance(detailed, list) and any(cls.listed_product(item) is not None for item in detailed):
            return None  # a sibling variant has its own id: the card's product may not be this variant's
        product = facts.get("card_tcgplayer")  # the candidate's copy, the same value the projection compares
        return product if cls.usable_product(product) else None

    @classmethod
    def shared_block_product(cls, facts):
        """The one product a variant's block lists under two or more keys, when it is the variant's own ID, or None."""
        lookup = facts["lookup"]
        if not isinstance(facts["descriptor"], dict) or cls.special(facts["descriptor"]):
            return None
        pricing = lookup.get("pricing") if isinstance(lookup, dict) else None
        block = pricing.get("tcgplayer") if isinstance(pricing, dict) else None
        if not isinstance(block, dict):
            return None
        listed_products = [value["productId"] for key, value in block.items()
                           if key not in cls.BLOCK_METADATA and isinstance(value, dict) and "productId" in value]
        own = cls.listed_product(lookup)
        plain = cls.plain(facts["descriptor"])
        fitting = cls.FINISH_KEYS.get(plain.get("type", plain.get("finish")), frozenset())
        if not fitting & {key for key in block if key not in cls.BLOCK_METADATA}:
            return None  # no key of the block fits this Edition's finish: TCGdex's id may be another card's
        if len(listed_products) < 2 or not cls.usable_product(own) or any(product != own or type(product) is not int
                                                                          for product in listed_products):
            return None
        return own

    @classmethod
    def promo_product(cls, facts):
        """V4's number and name path; for a name-only set, the one numbered product named exactly like the card."""
        display = facts["display"]
        if display["set_id"] not in cls.NAME_ONLY_SETS:
            return super().promo_product(facts)
        if cls.special(facts["descriptor"]) or facts.get("set_name_count") != 1:
            return None
        wanted = cls.fold(display["display_name"])
        exact = {candidate["product_id"] for candidate in facts.get("tcgplayer_candidates") or ()
                 if cls.number_key(candidate.get("number")) is not None and cls.fold(candidate["name"]) == wanted}
        return next(iter(exact)) if len(exact) == 1 else None

    @classmethod
    def evaluate(cls, facts, verified_elsewhere):
        result = super().evaluate(facts, verified_elsewhere)
        if not isinstance(result, Failure):
            return result
        if result.reason == "no_product":
            product = cls.card_product(facts)
        elif result.reason == "conflict":
            product = cls.shared_block_product(facts)
        else:
            product = None
        if product is None:
            return result
        variant = cls.finish_key(cls.plain(facts["descriptor"]))
        return Failure("duplicate") if verified_elsewhere(product, variant) else (product, variant)


class MatchingRulesV6(MatchingRulesV5):
    """V5, then the reviewed main-set path (design section 4.16): cards of the sets in ``TCGPLAYER_SET_GROUPS`` that have no
    TCGdex TCGplayer ID anywhere (not on the variant, the card or a sibling variant) take V4's number-and-name path over
    the products of all the set's TCGCSV groups, with the reviewed name equivalences applied to both names first.

    * Exactly one product on the card's number, across the listed groups, must have an equivalent name. Two such
      products, or none, leave the Edition ``no_product``.
    * A Special Edition (V4's ``special``) is never matched.
    * The equivalences are ``delta`` (``Ampharos δ`` = ``Ampharos (Delta Species)``), ``hyphen-suffix`` (``Leafeon-GX`` =
      ``Leafeon GX``, also -EX, -V, -VMAX, -VSTAR, -ex), ``apostrophe`` (a curly ``’`` = ``'``) and ``accent`` (an accented
      letter = the plain letter). Nothing else is folded: ``LV.X``, ``(Prime)``, stamps and forme qualifiers still fail.
    * V5's sets keep V5's exact-name behaviour.

    The set table is the one the owner accepted on 2026-10-27 in docs/planning/tcgcsv-prices/set-groups-report.md (a test
    keeps the two equal). New sets or changes to these rules ship as a later rule version, never as an edit of this class.
    """
    TCGPLAYER_SET_GROUPS = {"base2": (635,), "base4": (605,), "bw1": (1400,), "bw10": (1370,), "bw11": (1409, 1465),
                           "bw2": (1424,), "bw4": (1412,), "bw5": (1386,), "bw6": (1394,), "bw7": (1408,),
                           "bw8": (1413,), "bw9": (1382,), "dp1": (1430,), "dp5": (1390,), "dp6": (1417,),
                           "dp7": (1369,), "ex11": (1429,), "ex12": (1378,), "ex13": (1379,), "ex14": (1395,),
                           "ex15": (1411,), "ex7": (1428,), "ex9": (1410,), "g1": (1728, 1729), "neo1": (1396,),
                           "neo2": (1434,), "neo3": (1389,), "neo4": (1444,), "ru1": (1433,), "sm10": (2420,),
                           "sm11": (2464,), "sm115": (2480,), "sm12": (2534,), "sm3.5": (2054,), "sm5": (2178,),
                           "sm6": (2209,), "sm7": (2278,), "sm7.5": (2295,), "sm8": (2328,), "sm9": (2377,),
                           "sma": (2594,), "swsh1": (2585,), "swsh3.5": (2685,), "xy0": (1522,), "xy10": (1780,),
                           "xy11": (1815,), "xy12": (1842,), "xy2": (1464,), "xy8": (1661,), "xy9": (1701,)}
    # Callers that only need to know which sets take a reviewed path, or one group of a set, read ``TCGPLAYER_GROUPS``;
    # the candidates come from every group of ``TCGPLAYER_SET_GROUPS`` (see ``multi_group_candidates``).
    TCGPLAYER_GROUPS = {**MatchingRulesV5.TCGPLAYER_GROUPS, **{set_id: groups[0] for set_id, groups in TCGPLAYER_SET_GROUPS.items()}}
    EQUIVALENCES = ("delta", "hyphen-suffix", "apostrophe", "accent")
    DELTA = re.compile(r"^(?P<head>.*?)\s*δ$")
    HYPHEN_SUFFIX = re.compile(r"(?<=\S)-(?P<suffix>ex|gx|v|vmax|vstar)\b")
    CURLY_APOSTROPHES = str.maketrans({"\u2019": "'", "\u2018": "'", "\u02bc": "'", "`": "'"})

    @classmethod
    def table(cls):
        return {**super().table(), "tcgplayer_set_groups": {set_id: list(groups) for set_id, groups in cls.TCGPLAYER_SET_GROUPS.items()},
                "name_equivalences": list(cls.EQUIVALENCES), "multi_group_candidates": _source(multi_group_candidates),
                "v6_set_path_facts": _source(v6_set_path_facts)}

    @classmethod
    def strip_accents(cls, text):
        """The text without combining marks (é -> e); characters with no decomposition (such as δ) stay."""
        return unicodedata.normalize("NFC", "".join(char for char in unicodedata.normalize("NFD", text)
                                                    if unicodedata.category(char) != "Mn"))

    @classmethod
    def equivalent(cls, folded):
        """A folded name with the four reviewed equivalences applied."""
        found = cls.DELTA.match(folded)
        if found:
            folded = f"{found.group('head')} (delta species)"
        folded = cls.HYPHEN_SUFFIX.sub(r" \g<suffix>", folded)
        return cls.strip_accents(folded.translate(cls.CURLY_APOSTROPHES))

    @classmethod
    def promo_product(cls, facts):
        """For a main set, the one product on the card's number (any listed group) whose equivalent name equals the card's."""
        display = facts["display"]
        if display["set_id"] not in cls.TCGPLAYER_SET_GROUPS:
            return super().promo_product(facts)
        if cls.special(facts["descriptor"]):
            return None
        wanted = cls.equivalent(cls.fold(display["display_name"]))
        exact = {candidate["product_id"] for candidate in facts.get("tcgplayer_candidates") or ()
                 if cls.equivalent(cls.match_name(candidate["name"], display["collector_number"])) == wanted}
        return next(iter(exact)) if len(exact) == 1 else None


LIVE_RULES = {1: LiveRulesV1}
MATCHING_RULES = {1: MatchingRulesV1, 2: MatchingRulesV2, 3: MatchingRulesV3, 4: MatchingRulesV4,
                  5: MatchingRulesV5, 6: MatchingRulesV6}
REGISTRIES = {LIVE: LIVE_RULES, MATCHING: MATCHING_RULES}


def _source(obj):
    try:
        return inspect.getsource(obj)
    except (OSError, TypeError):
        return getattr(obj, "__qualname__", repr(obj))


def code_digest(kind: str, version: int) -> str:
    """sha256 of the rule's reviewed table plus all interpreter source it executes.

    Inherited rule classes and the shared helpers are covered, so a subclass cannot
    pick up unreviewed logic from its base without changing the approved digest.
    """
    rule = REGISTRIES[kind][version]
    parts = [canonical(rule.table())]
    parts += [_source(klass) for klass in rule.__mro__ if klass is not object]
    parts += [_source(helper) for helper in (normalized_name, is_unspecified, canonical)]
    return hashlib.sha256("\n".join(parts).encode()).hexdigest()


@dataclass(frozen=True)
class ActiveRule:
    kind: str
    version: int
    activation_id: object
    rule: type


def load_active(conn, kind):
    row = conn.execute("""SELECT a.id,a.version,a.code_digest FROM catalog_rule_state s
      JOIN catalog_rule_activation a ON a.id=s.activation_id WHERE s.kind=%s""", (kind,)).fetchone()
    if not row or row["version"] is None:
        return None
    rule = REGISTRIES[kind].get(row["version"])
    if rule is None or code_digest(kind, row["version"]) != row["code_digest"]:
        return None  # Fail closed: unknown version or code that is no longer the approved code.
    return ActiveRule(kind, row["version"], row["id"], rule)


# ---------------------------------------------------------------- marketplace state


@dataclass(frozen=True)
class EditionState:
    state: str = "unverified"
    reason: str | None = None
    product_id: int | None = None
    quote_variant: str | None = None
    basis: str | None = None
    decision_id: object = None
    activation_id: object = None
    accepted_fingerprint: str | None = None
    auto_closed: bool = False
    accepted_projection: str | None = None  # fingerprint of the rule inputs of the accepted candidate


EDITION_COLUMNS = ("mapping_state", "mapping_reason", "product_id", "quote_variant", "mapping_basis", "mapping_decision_id",
                   "matching_activation_id", "accepted_fingerprint", "auto_closed", "accepted_projection")


def edition_state(row) -> EditionState:
    return EditionState(*(row[column] for column in EDITION_COLUMNS))


def rule_projection(mapping_candidate):
    """The candidate inputs a verified mapping depends on. The card-level TCGplayer ID counts only when the candidate carries
    it, which ``catalog.edition_metadata`` does only for an Edition whose own lookup names no TCGdex ID."""
    projection = MatchingRulesV1.projection(mapping_candidate.get("correspondence"), mapping_candidate.get("candidate") or {})
    card = mapping_candidate.get("card_tcgplayer")
    return projection if card is None else {**projection, "card_tcgplayer": card}


def _product_variant(facts, found):
    [(key, product)] = found.items()
    return product, MatchingRulesV1.variant(facts["descriptor"], key)


def _projection_fp(facts):
    return fingerprint(rule_projection({"correspondence": facts["correspondence"], "candidate": facts["lookup"],
                                                 "card_tcgplayer": facts.get("card_tcgplayer")}))


def only_product(lookup):
    """The one TCGplayer product the candidate names, or None.

    TCGdex repeats a card's TCGplayer block once per finish key, often with one product under every key, so a block whose
    entries all name one product names that product (ADR 0027). Its ``thirdParty.tcgplayer``, when listed, must agree.
    Two different products, or none, are no one product."""
    _, found = MatchingRulesV1.products(lookup)
    if not found or any(isinstance(value, bool) or not isinstance(value, int) or value < 1 for value in found.values()):
        return None
    products = set(found.values())
    listed = MatchingRulesV4.listed_product(lookup)
    return next(iter(products)) if len(products) == 1 and listed in (None, *products) else None


def names_owner_product(current, facts):
    """The candidate names exactly the product the owner chose for this Edition: it agrees with the owner (ADR 0026)."""
    problem, found = MatchingRulesV1.products(facts["lookup"])
    return (current.basis == "maintainer" and facts["correspondence"] == "source_candidate" and problem is None
            and list(found.values()) == [current.product_id])


def default_accept_edition(current, facts, rejections, active, verified_elsewhere):
    """Re-verify a rule mapping against current evidence; owner choices are never followed."""
    if (current.basis != 'matching_rule' or active is None
            or facts['correspondence'] != 'source_candidate' or facts['fingerprint'] in rejections):
        return None
    result = active.rule.evaluate(facts, verified_elsewhere)
    if isinstance(result, Failure):
        return None
    product_id, quote_variant = result
    # Check the derived result too: a rule may select a different product than the raw lookup.
    if verified_elsewhere(product_id, quote_variant):
        return None
    return EditionState(state='verified', product_id=product_id, quote_variant=quote_variant,
                        basis='matching_rule', activation_id=active.activation_id,
                        accepted_fingerprint=facts['fingerprint'], accepted_projection=_projection_fp(facts),
                        auto_closed=True)


def lock_report_target(conn, kind, target_id):
    """Serialize report insertion using its physical-target foreign key (migration 023).

    Call after the catalog clock. Report
    submission takes KEY SHARE on this row. Never wait while holding the clock:
    existing writers can hold target FK locks before requesting that clock.
    Recheck reports in a fresh statement after acquiring UPDATE NOWAIT.
    """
    if kind == 'edition':
        conn.execute('SELECT id FROM catalog_edition WHERE id=%s FOR UPDATE NOWAIT', (target_id,))
    else:
        conn.execute('SELECT id FROM catalog_printing WHERE id=%s FOR UPDATE NOWAIT', (target_id,))


def open_marketplace_report(conn, edition_id):
    # Literal statuses mirror metadata_reviews.OPEN; importing it here would create a cycle.
    return conn.execute("""SELECT 1 FROM catalog_metadata_report WHERE target='marketplace'
      AND edition_id=%s AND status IN ('pending','needs_info') LIMIT 1""", (edition_id,)).fetchone() is not None


def open_live_report(conn, printing_id):
    # Literal statuses mirror metadata_reviews.OPEN.
    return conn.execute("""SELECT 1 FROM catalog_metadata_report WHERE target='live'
      AND printing_id=%s AND status IN ('pending','needs_info') LIMIT 1""", (printing_id,)).fetchone() is not None


def evaluate_edition(current, facts, rejections, active, verified_elsewhere):
    """Next marketplace state for one Edition given a changed or re-examined candidate.

    ``facts`` carries: fingerprint, correspondence, lookup, descriptor, source, source_id,
    source_record and display. ``rejections`` are source fingerprints a maintainer already
    rejected. ``verified_elsewhere(product_id)`` says another Printing's verified Edition
    holds that product. Returns a new EditionState.
    """
    candidate_fp = facts["fingerprint"]
    if current.state == "quarantined":
        return current  # Strict clearing: nothing but a maintainer decision lifts it.
    projection_fp = _projection_fp(facts)
    if current.state == "verified":
        if candidate_fp == current.accepted_fingerprint or candidate_fp in rejections:
            return current
        if current.accepted_projection is not None and projection_fp == current.accepted_projection:
            return replace(current, accepted_fingerprint=candidate_fp)  # enrichment the rule never reads: accept silently
        if facts.get("card_tcgplayer") is not None and current.accepted_projection == fingerprint(rule_projection(
                {"correspondence": facts["correspondence"], "candidate": facts["lookup"]})):
            # A candidate stored before the card-level ID was kept gains it: enrichment, not a change. A later change or
            # removal of the value moves the projection and quarantines as usual.
            return replace(current, accepted_fingerprint=candidate_fp, accepted_projection=projection_fp)
        if names_owner_product(current, facts):
            return replace(current, accepted_fingerprint=candidate_fp, accepted_projection=projection_fp)
        problem, found = MatchingRulesV1.products(facts["lookup"])
        product = only_product(facts["lookup"])
        if facts["correspondence"] == "unresolved":
            reason = "physical_conflict"
        elif problem == "conflict" and product is None:
            reason = "candidate_conflict"
        elif (verified_elsewhere(*_product_variant(facts, found)) if problem is None
              else product is not None and verified_elsewhere(product)):
            reason = "duplicate_mapping"
        else:
            reason = "candidate_changed"
        return replace(current, state="quarantined", reason=reason, auto_closed=True)
    # unverified
    if is_unspecified(facts["descriptor"]):
        return replace(current, reason="unspecified_variant")
    if current.reason == "reviewed_unmapped":
        return current
    if current.auto_closed:
        return replace(current, reason=current.reason or "no_matching_rule")
    if active is None:
        return replace(current, reason="no_matching_rule")  # no rejection lookup needed on the default path
    if candidate_fp in rejections:
        return replace(current, reason="reviewed_unmapped")
    result = active.rule.evaluate(facts, verified_elsewhere)
    if isinstance(result, Failure):
        return replace(current, reason="duplicate_mapping" if result.reason == "duplicate" else "rule_failed")
    product_id, quote_variant = result
    return EditionState(state="verified", reason=None, product_id=product_id, quote_variant=quote_variant,
                        basis="matching_rule", activation_id=active.activation_id, accepted_fingerprint=candidate_fp,
                        auto_closed=True, accepted_projection=projection_fp)


def complete_quote_variant(current, facts, active, verified_elsewhere):
    """A matching-rule Edition verified without a quote variant gets the one the active rule now names.

    Only while the accepted candidate is unchanged and the active rule confirms the same product; the state, product and
    basis stay as they are, and the activation that named the variant is recorded. Anything else returns ``current``.
    """
    if (current.state != "verified" or current.quote_variant is not None or current.basis != "matching_rule"
            or active is None or facts["fingerprint"] != current.accepted_fingerprint):
        return current
    result = active.rule.evaluate(facts, verified_elsewhere)
    if isinstance(result, Failure) or result[0] != current.product_id or result[1] is None:
        return current
    return replace(current, quote_variant=result[1], activation_id=active.activation_id)


# ---------------------------------------------------------------- Live state


@dataclass(frozen=True)
class PrintingState:
    state: str = "unsupported"
    reason: str | None = "no_active_rule"
    basis: str | None = None
    inputs: object = None
    identity: object = None
    claim: str | None = None
    decision_id: object = None
    activation_id: object = None
    accepted_fingerprint: str | None = None
    auto_closed: bool = False
    accepted_projection: str | None = None  # fingerprint of the rule inputs of the accepted export candidate


PRINTING_COLUMNS = ("live_state", "live_reason", "live_basis", "live_inputs", "live_identity", "live_claim",
                    "live_decision_id", "live_activation_id", "live_accepted_fingerprint", "live_auto_closed",
                    "live_accepted_projection")


def printing_state(row) -> PrintingState:
    return PrintingState(*(row[column] for column in PRINTING_COLUMNS))


def claim_key(identity) -> str:
    return f"{identity['set_code'].casefold()}|{identity['number'].casefold()}"


def evaluate_printing(current, export_candidate, contested, rejections, active, collides, reviewed=False, display=None):
    """Next Live state for one Printing.

    ``contested`` is True while an identity review (name, reference or variant) is pending.
    ``collides(claim)`` says another Printing derives the same set code and number.
    ``reviewed`` marks a maintainer decision being applied, which alone may lift suspension.
    ``display`` is the established Printing display, which a source-derived identity must match.
    """
    candidate_fp = fingerprint(export_candidate)
    projection_fp = fingerprint(LiveRulesV1.projection(export_candidate) if active is None else active.rule.projection(export_candidate))
    if not reviewed:
        if current.state == "suspended":
            return current
        if current.state == "unsupported" and (current.auto_closed or current.reason == "reviewed_unsupported"):
            return current
    maintainer = current.decision_id is not None and current.inputs is not None
    derived = Failure("no_active_rule")
    if active is not None:
        derived = (active.rule.derive_reviewed(current.inputs) if maintainer else active.rule.derive_source(export_candidate, display))
    claim = claim_key(derived) if isinstance(derived, dict) else None
    was_eligible = current.state == "eligible" or current.state == "suspended" or current.auto_closed

    def deny(reason, claim=claim):
        # Once a Printing has been eligible, losing eligibility is a suspension, never a quiet downgrade.
        state = "suspended" if was_eligible else "unsupported"
        return replace(current, state=state, reason=reason, basis=None if state == "unsupported" else current.basis,
                       identity=None, claim=claim, activation_id=None if state == "unsupported" else current.activation_id,
                       auto_closed=was_eligible)

    if isinstance(derived, Failure):
        if derived.reason == "conflicting_input" and not reviewed and contested():
            return deny("identity_review_pending", None)  # the pending review is the better explanation
        return deny(derived.reason, None)
    if collides(claim):
        return deny("conflicting_input")
    if not reviewed:
        if candidate_fp in rejections and current.state != "eligible":
            return replace(current, state="unsupported", reason="reviewed_unsupported", identity=None, claim=None)
        if contested():
            return deny("identity_review_pending")
        if current.state == "eligible" and candidate_fp != current.accepted_fingerprint and candidate_fp not in rejections \
                and (current.accepted_projection is None or current.accepted_projection != projection_fp):
            return deny("source_changed")  # a rule input moved; other export changes are accepted silently below
        if current.state == "eligible" and derived != current.identity:
            return deny("rule_uncovered")  # A different rule version must not change a public identity unreviewed.
    return PrintingState(state="eligible", reason=None, basis="maintainer" if maintainer else "rule",
                         inputs=current.inputs if maintainer else None, identity=derived, claim=claim,
                         decision_id=current.decision_id if maintainer else None, activation_id=active.activation_id,
                         accepted_fingerprint=candidate_fp, auto_closed=True, accepted_projection=projection_fp)


# ---------------------------------------------------------------- persistence


class LazySet:
    """A set loaded on first membership test, so unchanged paths issue no query."""

    def __init__(self, load):
        self.load, self.values = load, None

    def __contains__(self, value):
        if self.values is None:
            self.values = set(self.load())
        return value in self.values


class TargetContext:
    """Active rules and per-operation scratch shared by every refresh in one transaction."""

    def __init__(self, conn):
        self.conn = conn
        self.live = load_active(conn, LIVE)
        self.matching = load_active(conn, MATCHING)
        self.run_claims = Counter()
        self._waiting = None

    def source_claim(self, export, display=None):
        if self.live is None:
            return None
        derived = self.live.rule.derive_source(export, display)
        return claim_key(derived) if isinstance(derived, dict) else None

    def prime_claims(self, exports):
        """Count source-derived Live claims so same-operation collisions leave neither side eligible."""
        for export in exports:
            claim = self.source_claim(export)
            if claim:
                self.run_claims[claim] += 1

    def waiting(self, printing_id):
        """Printings parked as contested or colliding; they re-evaluate when their cause may have cleared."""
        if self._waiting is None:
            self._waiting = {row["printing_id"] for row in self.conn.execute("""SELECT printing_id FROM catalog_printing_metadata
              WHERE live_state='unsupported' AND NOT live_auto_closed
                AND live_reason IN ('identity_review_pending','conflicting_input')""")}
        return printing_id in self._waiting


def verified_elsewhere(conn, printing_id, edition_id):
    """Whether a (product, quote variant) pair is already held by another verified Edition.

    A product may be shared by sibling Editions, but never by another Printing. A quote variant
    names one price slot of the Printing's source card, so it belongs to a single verified
    Edition of that Printing whatever product the sibling holds: the published quote lookup
    carries the card and variant key, not the product.
    """
    def held(product_id, quote_variant=None):
        return conn.execute("""SELECT 1 FROM catalog_edition_metadata m JOIN catalog_edition e ON e.id=m.edition_id
          WHERE m.mapping_state='verified' AND m.edition_id<>%s
            AND ((m.product_id=%s AND e.printing_id<>%s)
              OR (e.printing_id=%s AND %s::text IS NOT NULL AND m.quote_variant=%s::text)) LIMIT 1""",
                            (edition_id, product_id, printing_id, printing_id, quote_variant, quote_variant)).fetchone() is not None
    return held


def reviewed_rule(active=None):
    """The matching rule whose reviewed set table callers read: the active one, else the newest registered rule.

    An active rule older than v4 has no set table, so the newest registered rule's table answers instead.
    """
    if active is not None and hasattr(active.rule, "TCGPLAYER_GROUPS"):
        return active.rule
    return MATCHING_RULES[max(MATCHING_RULES)]


def tcgplayer_candidates(conn, set_id, collector_number, rule=None):
    """TCGCSV products in the set's reviewed group for the rule's set path: the group's numbered products for a name-only
    set, otherwise those on the card's number."""
    rule = rule or reviewed_rule()
    if set_id in getattr(rule, "NAME_ONLY_SETS", ()):
        found = conn.execute("SELECT product_id,name,number FROM tcgplayer_product WHERE group_id=%s AND number_key IS NOT NULL "
                             "ORDER BY product_id", (rule.TCGPLAYER_GROUPS[set_id],))
    else:
        key = number_key(collector_number)
        if key is None:
            return []
        found = conn.execute("SELECT product_id,name,number FROM tcgplayer_product WHERE group_id=%s AND number_key=%s "
                             "ORDER BY product_id", (rule.TCGPLAYER_GROUPS[set_id], key))
    return [{"product_id": row["product_id"], "name": row["name"], "number": row["number"]} for row in found]


def multi_group_candidates(conn, set_id, collector_number, rule):
    """TCGCSV products on the card's number across every group the rule lists for the set (rule v6's ``TCGPLAYER_SET_GROUPS``).

    Kept apart from ``tcgplayer_candidates`` so the pinned source of rule v5 does not change."""
    key = number_key(collector_number)
    if key is None:
        return []
    found = conn.execute("SELECT product_id,name,number FROM tcgplayer_product WHERE group_id=ANY(%s) AND number_key=%s "
                         "ORDER BY product_id", (list(rule.TCGPLAYER_SET_GROUPS[set_id]), key))
    return [{"product_id": row["product_id"], "name": row["name"], "number": row["number"]} for row in found]


def v6_set_path_facts(conn, rule, row):
    """The set-path facts of a set in the rule's ``TCGPLAYER_SET_GROUPS`` (rule v6): its candidates across every listed group.
    Empty for any other set or rule, which then read ``set_path_facts``."""
    if row["set_id"] not in getattr(rule, "TCGPLAYER_SET_GROUPS", ()):
        return {}
    return {"tcgplayer_candidates": multi_group_candidates(conn, row["set_id"], row["collector_number"], rule)}


def set_path_facts(conn, rule, row):
    """The extra facts the rule's reviewed set path reads for one Edition row: candidates and, for name-only sets, the
    number of Printings in the set sharing the card's display name."""
    if row["set_id"] not in rule.TCGPLAYER_GROUPS:
        return {}
    facts = {"tcgplayer_candidates": tcgplayer_candidates(conn, row["set_id"], row["collector_number"], rule)}
    if row["set_id"] in getattr(rule, "NAME_ONLY_SETS", ()):
        facts["set_name_count"] = conn.execute("SELECT count(*) AS n FROM catalog_printing_display WHERE set_id=%s AND lower(display_name)=lower(%s)",
                                               (row["set_id"], row["display_name"])).fetchone()["n"]
    return facts


def card_tcgplayer_candidate(record, lookup):
    """The card-level TCGplayer ID an Edition's candidate keeps (``mapping_candidate.card_tcgplayer``), or None.

    Kept only when the Edition's own lookup names no TCGdex ID. The catalog import and the rule rollout's candidate refresh
    (``add_card_tcgplayer``) both call this, so the two cannot disagree.
    """
    third_party = record.get("thirdParty") if isinstance(record, dict) else None
    card_product = third_party.get("tcgplayer") if isinstance(third_party, dict) else None
    return card_product if card_product is not None and not MatchingRulesV4.has_tcgdex_id(lookup) else None


def add_card_tcgplayer(conn, edition_ids):
    """Give candidates stored before the import kept ``card_tcgplayer`` the key, rebuilt from the Printing's stored record.

    ``catalog_printing_metadata.source_record`` keeps ``thirdParty``, so the card-level ID can be rebuilt; the lookup itself
    cannot (quotes are stripped), but the stored candidate already holds it. Only a candidate without the key is touched, so a
    rerun changes nothing. This is enrichment (``catalog.inputs_moved``): the mapping state and revision never change here.
    The rows are locked in id order, as ``refresh_editions`` reads them next. Returns how many candidates gained the key.
    """
    if not edition_ids:
        return 0
    rows = conn.execute("""SELECT em.edition_id,em.mapping_candidate,pm.source_record FROM catalog_edition_metadata em
      JOIN catalog_edition e ON e.id=em.edition_id LEFT JOIN catalog_printing_metadata pm ON pm.printing_id=e.printing_id
      WHERE em.edition_id=ANY(%s) AND em.mapping_candidate<>'{}'::jsonb AND NOT em.mapping_candidate ? 'card_tcgplayer'
      ORDER BY em.edition_id FOR UPDATE OF em""", (list(edition_ids),)).fetchall()
    gained = 0
    for row in rows:
        candidate = row["mapping_candidate"]
        product = card_tcgplayer_candidate(row["source_record"] or {}, candidate.get("candidate") or {})
        if product is None:
            continue
        conn.execute("UPDATE catalog_edition_metadata SET mapping_candidate=%s::jsonb, updated_at=now() WHERE edition_id=%s",
                     (json.dumps({**candidate, "card_tcgplayer": product}), row["edition_id"]))
        gained += 1
    return gained


# An Edition the owner approved from an Edition proposal (#705, ADR 0027): an added Edition or one whose finish the owner
# corrected. The owner owns it: the import carries it and never re-evaluates its mapping from TCGdex.
OWNER_APPROVED = "EXISTS (SELECT 1 FROM edition_proposal_decision d WHERE d.edition_id=e.id AND d.decision='approved')"


def edition_facts(conn, context, row):
    candidate = row["mapping_candidate"]
    rule = reviewed_rule(context.matching)
    facts = {"fingerprint": fingerprint(candidate), "correspondence": candidate.get("correspondence"),
             "lookup": candidate.get("candidate") or {}, "card_tcgplayer": candidate.get("card_tcgplayer"),
             "descriptor": row["descriptor"], "source": row["source"],
             "source_id": row["source_id"], "source_record": row["source_record"] or {},
             "display": {"set_id": row["set_id"], "collector_number": row["collector_number"],
                         "display_name": row["display_name"]} if row["set_id"] is not None else None}
    if hasattr(rule, "TCGPLAYER_GROUPS"):  # a release whose newest rule predates v4 has no set table
        facts.update(v6_set_path_facts(conn, rule, row) or set_path_facts(conn, rule, row))  # one candidate query per row
    return facts


def write_edition_state(conn, edition_id, current, new):
    bump = 1 if (new.state == "verified") != (current.state == "verified") else 0
    conn.execute("""UPDATE catalog_edition_metadata SET mapping_state=%s,mapping_reason=%s,product_id=%s,quote_variant=%s,
      mapping_basis=%s,mapping_decision_id=%s,matching_activation_id=%s,accepted_fingerprint=%s,accepted_projection=%s,
      auto_closed=%s,mapping_revision=mapping_revision+%s,updated_at=now() WHERE edition_id=%s""",
                 (new.state, new.reason, new.product_id, new.quote_variant, new.basis, new.decision_id,
                  new.activation_id, new.accepted_fingerprint, new.accepted_projection, new.auto_closed, bump, edition_id))


def refresh_editions(conn, context, edition_ids, complete=False):
    """Re-evaluate marketplace state for Editions whose candidate changed or whose rule changed.

    ``complete`` also gives an unchanged verified Edition the quote variant the active rule now names
    (``complete_quote_variant``). An ``OWNER_APPROVED`` Edition is never re-evaluated: only an owner action changes its
    mapping (ADR 0027).
    """
    # The price runner imports the pure rule helpers without PostgreSQL installed.
    from psycopg.errors import LockNotAvailable

    if not edition_ids:
        return 0
    rows = conn.execute(f"""SELECT e.id,e.printing_id,e.descriptor,p.source,p.source_id,em.mapping_candidate,
      em.mapping_state,em.mapping_reason,em.product_id,em.quote_variant,em.mapping_basis,em.mapping_decision_id,
      em.matching_activation_id,em.accepted_fingerprint,em.accepted_projection,em.auto_closed,pm.source_record,
      d.set_id,d.collector_number,d.display_name
      FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
      JOIN catalog_edition_metadata em ON em.edition_id=e.id
      LEFT JOIN catalog_printing_metadata pm ON pm.printing_id=p.id
      LEFT JOIN catalog_printing_display d ON d.printing_id=p.id
      WHERE e.id=ANY(%s) AND NOT {OWNER_APPROVED} ORDER BY e.id""", (list(edition_ids),)).fetchall()
    changed = 0
    for row in rows:
        candidate = row["mapping_candidate"]
        if not candidate:
            continue  # Never imported: nothing to evaluate.
        facts = edition_facts(conn, context, row)
        rejections = LazySet(lambda edition_id=row["id"]: [r["source_fingerprint"] for r in conn.execute(
            "SELECT source_fingerprint FROM catalog_metadata_rejection WHERE edition_id=%s AND target='marketplace'",
            (edition_id,))])
        current = edition_state(row)
        elsewhere = verified_elsewhere(conn, row["printing_id"], row["id"])
        new = evaluate_edition(current, facts, rejections, context.matching, elsewhere)
        if (current.state == 'verified' and new.state == 'quarantined' and new.reason == 'candidate_changed'
                and not open_marketplace_report(conn, row['id'])):
            accepted = default_accept_edition(current, facts, rejections, context.matching, elsewhere)
            if accepted is not None:
                try:
                    # A busy physical target is an ordinary quarantine, not an import failure.
                    with conn.transaction():
                        lock_report_target(conn, 'edition', row['id'])
                        reported = open_marketplace_report(conn, row['id'])
                        if not reported:
                            record_settlement(conn, subject='edition', action='default_accepted', edition_id=row['id'],
                                              printing_id=row['printing_id'], before=asdict(current), after=asdict(accepted))
                    if not reported:
                        new = accepted
                except LockNotAvailable:
                    pass  # savepoint rolled back; retain candidate_changed and write no audit

        if complete and new == current:
            new = complete_quote_variant(current, facts, context.matching, elsewhere)
        if new == current:
            continue
        write_edition_state(conn, row["id"], current, new)
        changed += 1
    return changed


PRINTING_SELECT = """SELECT m.export_candidate,m.live_state,m.live_reason,m.live_basis,m.live_inputs,m.live_identity,m.live_claim,
  m.live_decision_id,m.live_activation_id,m.live_accepted_fingerprint,m.live_auto_closed,
  m.live_accepted_projection,d.set_id,d.collector_number,d.display_name
  FROM catalog_printing_metadata m LEFT JOIN catalog_printing_display d ON d.printing_id=m.printing_id
  WHERE m.printing_id=%s"""


def _write_printing(conn, printing_id, new):
    conn.execute("""UPDATE catalog_printing_metadata SET live_state=%s,live_reason=%s,live_basis=%s,live_inputs=%s::jsonb,
      live_identity=%s::jsonb,live_claim=%s,live_decision_id=%s,live_activation_id=%s,live_accepted_fingerprint=%s,
      live_accepted_projection=%s,live_auto_closed=%s,updated_at=now() WHERE printing_id=%s""",
                 (new.state, new.reason, new.basis, None if new.inputs is None else json.dumps(new.inputs),
                  None if new.identity is None else json.dumps(new.identity), new.claim, new.decision_id,
                  new.activation_id, new.accepted_fingerprint, new.accepted_projection, new.auto_closed, printing_id))


def refresh_printing(conn, context, printing_id, reviewed=False):
    """Re-evaluate Live state for one Printing and suspend any eligible Printing it collides with."""
    row = conn.execute(PRINTING_SELECT, (printing_id,)).fetchone()
    if row is None:
        return False
    current, export = printing_state(row), row["export_candidate"]
    display = ({"set_id": row["set_id"], "collector_number": row["collector_number"], "display_name": row["display_name"]}
               if row["set_id"] is not None else None)
    holders = {}

    def holders_of(claim):
        if claim not in holders:
            holders[claim] = conn.execute("""SELECT printing_id,live_state FROM catalog_printing_metadata
              WHERE live_claim=%s AND printing_id<>%s FOR UPDATE""", (claim, printing_id)).fetchall()
        return holders[claim]

    own = context.source_claim(export, display) if export else None

    def collides(claim):
        return bool(holders_of(claim)) or context.run_claims[claim] > (1 if own == claim else 0)

    rejections = LazySet(lambda: [r["source_fingerprint"] for r in conn.execute(
        "SELECT source_fingerprint FROM catalog_metadata_rejection WHERE printing_id=%s AND target='live'", (printing_id,))])

    def contested():
        return conn.execute("""SELECT 1 FROM catalog_review WHERE printing_id=%s AND status='pending' AND kind=ANY(%s) LIMIT 1""",
                            (printing_id, list(IDENTITY_REVIEW_KINDS))).fetchone() is not None

    new = evaluate_printing(current, export, contested, rejections, context.live, collides, reviewed, display)
    if new.reason == "conflicting_input" and new.claim:
        for other in holders_of(new.claim):
            if other["live_state"] == "eligible":
                peer = printing_state(conn.execute(PRINTING_SELECT, (other["printing_id"],)).fetchone())
                _write_printing(conn, other["printing_id"], replace(peer, state="suspended", reason="conflicting_input",
                                                                     identity=None, auto_closed=True))
    if new == current:
        return False
    _write_printing(conn, printing_id, new)
    return True


UNVERIFIED_EDITIONS = "mapping_state='unverified' AND NOT auto_closed"
QUOTE_VARIANT_EDITIONS = "mapping_state='verified' AND quote_variant IS NULL AND mapping_basis='matching_rule'"
LIVE_CANDIDATES = """live_state IN ('unsupported','eligible') AND NOT (live_state='unsupported'
            AND (live_auto_closed OR live_reason='reviewed_unsupported'))
            AND (export_candidate<>'{}'::jsonb OR live_inputs IS NOT NULL)"""


def record_activation(conn, kind, version, reviewer_id, evidence_url, reason, *, source="owner", release_commit=None, digest=None):
    """Insert an activation and point the rule state at it; returns its id. Re-evaluates nothing.

    Runs in the caller's transaction. ``digest`` overrides the code's digest for a rollback, which restores the digest
    recorded when its version was first applied.
    """
    if kind not in REGISTRIES or version is None or version not in REGISTRIES[kind]:
        raise ValueError("Unknown rule kind or version")
    revision = conn.execute("SELECT catalog_begin_correction() AS revision").fetchone()["revision"]
    activation = conn.execute("""INSERT INTO catalog_rule_activation(kind,version,code_digest,reviewer_id,evidence_url,reason,clock_revision,
      source,release_commit) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                              (kind, version, digest or code_digest(kind, version), reviewer_id, evidence_url, reason, revision,
                               source, release_commit)).fetchone()["id"]
    conn.execute("UPDATE catalog_rule_state SET activation_id=%s WHERE kind=%s", (activation, kind))
    return activation


def reevaluate_live(conn, context):
    """Re-evaluate every candidate Live Printing under the active live rule in this transaction; returns the count changed.

    One pass with the claims primed over all rows, so a collision is decided with both claimants present.
    """
    rows = conn.execute(f"""SELECT printing_id,export_candidate FROM catalog_printing_metadata
      WHERE {LIVE_CANDIDATES} ORDER BY printing_id""").fetchall()
    context.prime_claims(row["export_candidate"] for row in rows if row["export_candidate"])
    return sum(refresh_printing(conn, context, row["printing_id"]) for row in rows)


def activate_rule(conn, kind, version, reviewer_id, evidence_url, reason):
    """Record a maintainer's rule activation and re-evaluate affected targets in this transaction.

    The synchronous path for tests and seeds; a deploy applies rules through ``rule_rollout`` (ADR 0021), which
    batches the same work. Deactivation was removed.

    Re-evaluation covers unsupported and eligible Printings and unverified, not auto-closed
    Editions only: quarantined, suspended and previously verified targets are never re-qualified. A matching-rule
    Edition verified without a quote variant may gain the one the new rule names (``complete_quote_variant``).
    """
    if version is None:
        raise ValueError("Deactivation was removed (ADR 0021)")
    record_activation(conn, kind, version, reviewer_id, evidence_url, reason)
    context = TargetContext(conn)
    if kind == LIVE:
        return {"printings": reevaluate_live(conn, context), "editions": 0}
    ids = [row["edition_id"] for row in conn.execute(f"""SELECT edition_id FROM catalog_edition_metadata
      WHERE {UNVERIFIED_EDITIONS} ORDER BY edition_id""")]
    changed = sum(refresh_editions(conn, context, ids[start:start + 500]) for start in range(0, len(ids), 500))
    ids = [row["edition_id"] for row in conn.execute(f"""SELECT edition_id FROM catalog_edition_metadata
      WHERE {QUOTE_VARIANT_EDITIONS} ORDER BY edition_id""")]
    changed += sum(refresh_editions(conn, context, ids[start:start + 500], complete=True) for start in range(0, len(ids), 500))
    return {"printings": 0, "editions": changed}


def rematch_promos(conn, batch=500):
    """Re-evaluate unverified ``rule_failed`` Editions of the reviewed promo sets under the active rule; returns the count changed.

    For promos TCGCSV lists after the rule was activated. Batches of ``batch`` Editions, each in its own transaction.
    Does nothing without an active matching rule, so an Edition is never relabelled ``no_matching_rule`` here.
    """
    active = load_active(conn, MATCHING)
    if active is None:
        return 0
    ids = [row["edition_id"] for row in conn.execute("""SELECT m.edition_id FROM catalog_edition_metadata m
      JOIN catalog_edition e ON e.id=m.edition_id JOIN catalog_printing_display d ON d.printing_id=e.printing_id
      WHERE m.mapping_state='unverified' AND NOT m.auto_closed AND m.mapping_reason='rule_failed' AND d.set_id=ANY(%s)
      ORDER BY m.edition_id""", (list(reviewed_rule(active).TCGPLAYER_GROUPS),))]
    changed = 0
    for start in range(0, len(ids), batch):
        with conn.transaction():
            conn.execute("SELECT catalog_begin_correction()")
            changed += refresh_editions(conn, TargetContext(conn), ids[start:start + batch])
    return changed


# ---------------------------------------------------------------- readers (PostgreSQL is authoritative)


@dataclass(frozen=True)
class EditionTargets:
    state: str
    reason: str | None
    mapping_revision: int
    product_id: int | None
    quote_lookup: dict | None


@dataclass(frozen=True)
class LiveTarget:
    state: str
    reason: str | None
    identity: dict | None
    rule_version: int | None


def edition_targets(conn, ids):
    """Marketplace eligibility per Edition. Product and price lookup exist only while verified."""
    result = {}
    for row in conn.execute("""SELECT m.edition_id,m.mapping_state,m.mapping_reason,m.mapping_revision,m.product_id,m.quote_variant,
      p.source,p.source_id FROM catalog_edition_metadata m JOIN catalog_edition e ON e.id=m.edition_id
      JOIN catalog_printing p ON p.id=e.printing_id WHERE m.edition_id=ANY(%s)""", (list(ids),)):
        verified = row["mapping_state"] == "verified"
        lookup = ({"source": "tcgdex", "card": row["source_id"], "variant": row["quote_variant"]}
                  if verified and row["quote_variant"] and row["source"] == "tcgdex" and row["source_id"] else None)
        result[row["edition_id"]] = EditionTargets(
            row["mapping_state"], None if verified else row["mapping_reason"], row["mapping_revision"],
            row["product_id"] if verified else None, lookup)
    return result


def printing_live(conn, ids):
    """Live eligibility per Printing, independent of any Edition's marketplace state."""
    result = {}
    for row in conn.execute("""SELECT m.printing_id,m.live_state,m.live_reason,m.live_identity,a.version
      FROM catalog_printing_metadata m LEFT JOIN catalog_rule_activation a ON a.id=m.live_activation_id
      WHERE m.printing_id=ANY(%s)""", (list(ids),)):
        eligible = row["live_state"] == "eligible"
        result[row["printing_id"]] = LiveTarget(row["live_state"], row["live_reason"], row["live_identity"] if eligible else None,
                                                row["version"])
    return result
