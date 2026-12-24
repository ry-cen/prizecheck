"""Manual English catalog import. The worker is a replaceable process, not a timer."""
import gzip
import hashlib
import json
import logging
import os
import random
import re
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import date
from typing import NamedTuple
from urllib.parse import quote
from uuid import UUID

import httpx
import psycopg
from psycopg.rows import dict_row

from app.core.catalog.generation_statistics import refresh_generation_statistics
from .review_settlement import AUTO_STATUSES, reopen_review, settle_source_reviews
from .card_attributes import refresh_card_attributes
from .card_identity import card_identity_key
from .catalog_run_states import (LEASE_INTERVAL_SQL, OUTCOME_FAILED, OUTCOME_SUCCEEDED, PHASE_COMPLETE,
                                 PHASE_ENUMERATING, PHASE_FAILED, PHASE_FETCHING, PHASE_PROMOTING,
                                 PHASE_QUEUED, PHASE_VALIDATING)
from ..formats.format_standing import rebuild_stale_best_effort
from .evolution_roots import refresh_evolution_roots
from ..prices.catalog_targets import (IDENTITY_REVIEW_KINDS, OWNER_APPROVED, MatchingRulesV1, TargetContext, card_tcgplayer_candidate, fingerprint, normalized_name, refresh_editions, rule_projection,
                              refresh_printing)
from ..prices.price_binding import rebind_best_effort
from .public_catalog import publish_catalog_best_effort
from .reprint_groups import refresh_reprint_groups
from .set_counts import insert_set_counts, set_counts
from ..prices.tcgdex_record import distinct_variants, priced_variant, source_descriptor

BASE_URL = "https://api.tcgdex.net/v2/en/cards"
# Pokémon TCG Pocket is digital-only; its cards are not physical Card Printings.
EXCLUDED_SERIES = ("tcgp",)
SOURCE_ID_PATTERN = r"[A-Za-z0-9_.!%~-]{1,128}"
MAX_WORKERS = 8
MAX_CARDS = 100_000


class CatalogError(Exception):
    pass


# Physical identity, of a review and of an Edition, excludes mutable lookup and quote information (ADR 0026).
MUTABLE_SOURCE_KEYS = frozenset(("variantId", "pricing", "card_pricing", "cardmarket", "tcgplayer", "thirdParty", "tcgOnline"))
PHYSICAL_VARIANT_KEYS = frozenset(("finish", "type", "subtype", "size", "stamp", "stamps", "foil", "foilPattern"))


def physical_review_evidence(value):
    if isinstance(value, dict):
        return {key: physical_review_evidence(item) for key, item in value.items()
                if key not in MUTABLE_SOURCE_KEYS}
    if isinstance(value, list):
        return [physical_review_evidence(item) for item in value]
    return value


def marketplace_candidates(value):
    """Keep lookup identifiers separate from the changing quote payload."""
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if key in ("variantId", "thirdParty", "productId"):
                result[key] = item
            elif isinstance(item, (dict, list)):
                nested = marketplace_candidates(item)
                if nested:
                    result[key] = nested
        return result
    if isinstance(value, list):
        return [marketplace_candidates(item) for item in value]
    return {}


# Quote payloads are mutable price observations, never physical or lookup identity.
RECORD_QUOTE_KEYS = frozenset(("pricing", "card_pricing", "cardmarket", "tcgplayer"))
VARIANT_QUOTE_KEYS = frozenset(("pricing", "cardmarket", "tcgplayer"))
EXPORT_SET_KEYS = ("id", "name", "tcgOnline")


def without_quotes(record):
    """Source data retained for classification; quotes live in Edition quote candidates."""
    result = {key: value for key, value in record.items() if key not in RECORD_QUOTE_KEYS}
    if isinstance(result.get("variants_detailed"), list):
        result["variants_detailed"] = [
            {key: value for key, value in item.items() if key not in VARIANT_QUOTE_KEYS} if isinstance(item, dict) else item
            for item in result["variants_detailed"]]
    return result


def source_metadata(record):
    variants = record.get("variants_detailed")
    variants = variants if isinstance(variants, list) else []
    export = {key: record[key] for key in ("name", "category", "energyType", "set", "localId", "regulationMark") if key in record}
    if isinstance(export.get("set"), dict):
        # Set growth (card counts, logos) is not export target metadata.
        export["set"] = {key: export["set"][key] for key in EXPORT_SET_KEYS if key in export["set"]}
    return {
        "source_record": without_quotes(record),
        "unknown_fields": {"record": {key: value for key, value in record.items()
                         if key not in MUTABLE_SOURCE_KEYS and key not in
                         ("id", "name", "set", "localId", "image", "category", "energyType", "variants", "variants_detailed",
                          "regulationMark", "rarity", "illustrator", "dexId", "hp", "types", "evolveFrom", "stage", "suffix",
                          "item", "abilities", "attacks", "weaknesses", "resistances", "retreat", "legal", "description")},
                           "variants": [
            {key: value for key, value in item.items()
             if key not in PHYSICAL_VARIANT_KEYS and key not in MUTABLE_SOURCE_KEYS}
            if isinstance(item, dict) else {"unclassified": item}
            for item in variants]},
        "export_candidate": export,
    }


# An Edition the owner approved (a missing-card report) or replaced. A source variant is one only by an equal descriptor.
OWNER_SETTLED = """(EXISTS (SELECT 1 FROM catalog_override co WHERE co.edition_id=e.id)
  OR EXISTS (SELECT 1 FROM catalog_edition_replacement er WHERE er.edition_id=e.id))"""


def physical_key(descriptor) -> str:
    """A descriptor's physical facets as TCGdex wrote them, as a comparable key (ADR 0026)."""
    return json.dumps(physical_review_evidence(descriptor), sort_keys=True)


def facets(descriptor) -> str:
    """The finish collectors see, as a comparable key (ADR 0027): a descriptor's physical facets, the flags path's
    ``{finish: …}`` read as the detailed path's ``{type: …}`` and a missing size as standard."""
    physical = physical_review_evidence(descriptor)
    if isinstance(physical, dict) and "finish" in physical and "type" not in physical:
        physical["type"] = physical.pop("finish")
    if isinstance(physical, dict) and "type" in physical:
        physical.setdefault("size", "standard")
    return json.dumps(physical, sort_keys=True)


def owner_claims(descriptors: list[dict], owned: dict[str, dict], others: list[dict] = ()) -> dict[str, list[int]]:
    """{owned Edition's identity key: indexes into ``descriptors`` of the source variants it claims} (ADR 0027).

    ``owned`` maps each ``OWNER_APPROVED`` Edition's ``descriptor_key`` (its identity) to the descriptor it shows, and
    ``others`` are the descriptors of the Printing's other Editions. Each step claims only variants no earlier step did:

    1. the variant whose descriptor is an owned Edition's identity;
    2. the variants that show an owned Edition's finish (``facets``);
    3. the variants with the finish of an owned Edition's identity (TCGdex still lists the finish the owner corrected),
       unless another Edition's descriptor is exactly that variant.

    An Edition claims by its identity (steps 1 and 3) only when no other owned Edition shows that finish.
    """
    keys = [json.dumps(value, sort_keys=True) for value in descriptors]
    finishes = [facets(value) for value in descriptors]
    others = {json.dumps(value, sort_keys=True) for value in others}
    shown = {key: facets(value) for key, value in owned.items()}
    identity = {key: facets(json.loads(key)) for key in owned}
    by_identity = {key: all(finish != identity[key] for other, finish in shown.items() if other != key) for key in owned}
    steps = (lambda key, index: by_identity[key] and keys[index] == key,
             lambda key, index: finishes[index] == shown[key],
             lambda key, index: by_identity[key] and finishes[index] == identity[key] and keys[index] not in others)
    claims, claimed = {key: [] for key in owned}, set()
    for step in steps:
        found = {key: [index for index in range(len(descriptors)) if index not in claimed and step(key, index)]
                 for key in owned}
        for key, indexes in found.items():
            claims[key] += indexes
            claimed.update(indexes)
    return claims


def claims_ambiguous(claims: dict[str, list[int]]) -> bool:
    """An owned Edition claims two variants, or two owned Editions claim one: a person decides which is which."""
    claimed = [index for found in claims.values() for index in found]
    return any(len(found) > 1 for found in claims.values()) or len(claimed) != len(set(claimed))


def editions_of(variants: list[dict], stored: list[dict], settled: list[dict] = (),
                owned: dict[str, dict] | None = None) -> dict[str, int]:
    """Which source variant each Edition is: {identity key: index into ``variants``} (ADR 0026, ADR 0027).

    An ``OWNER_APPROVED`` Edition (``owned``, see ``owner_claims``) is the one variant it claims. The variants no owned
    Edition claims are matched to the Printing's other Editions, ``stored`` and ``settled`` (those ``OWNER_SETTLED``), by
    their descriptors. A variant whose source descriptor equals a stored or settled descriptor is that Edition.
    Otherwise a variant that no Edition has claimed is the stored Edition with the same physical facets when each is the
    only one of those variants and ``stored`` with them, so a variant keeps its Edition when TCGdex adds or changes its
    marketplace IDs. Variants that only their marketplace IDs tell apart match exactly or not at all.
    """
    claims = owner_claims([source_descriptor(item) for item in variants], owned or {}, [*stored, *settled])
    found = {key: indexes[0] for key, indexes in claims.items() if len(indexes) == 1}
    claimed = {index for indexes in claims.values() for index in indexes}
    free = [index for index in range(len(variants)) if index not in claimed]
    keys = [json.dumps(source_descriptor(variants[index]), sort_keys=True) for index in free]
    physical = [physical_key(source_descriptor(variants[index])) for index in free]
    for key in (json.dumps(value, sort_keys=True) for value in (*stored, *settled)):
        if keys.count(key) == 1:
            found[key] = free[keys.index(key)]
    stored_physical = [physical_key(value) for value in stored]
    for value, facet in zip(stored, stored_physical):
        key = json.dumps(value, sort_keys=True)
        if (key not in found and stored_physical.count(facet) == 1 and physical.count(facet) == 1
                and free[physical.index(facet)] not in found.values()):
            found[key] = free[physical.index(facet)]
    return found


def matching_inputs(rows) -> tuple[list[dict], list[dict], dict[str, dict]]:
    """``editions_of``'s inputs from a Printing's Edition rows {descriptor_key, descriptor, settled, owned}. The import
    and the mapping candidate both split Editions here, so they always find the same Editions."""
    stored = [row["descriptor"] for row in rows if not row["settled"] and not row["owned"]]
    settled = [row["descriptor"] for row in rows if row["settled"] and not row["owned"]]
    owned = {row["descriptor_key"]: row["descriptor"] for row in rows if row["owned"]}
    return stored, settled, owned


def variant_descriptors(record: dict, stored: list[dict] = (), settled: list[dict] = (),
                        owned: dict[str, dict] | None = None) -> tuple[list[dict], bool]:
    """The descriptor of each source variant's Edition, and whether the variants need a person.

    A variant an owned Edition claims (``owner_claims``), from ``variants_detailed`` or the flags, is left out: the
    import carries owned Editions itself. Any other variant is the stored or settled Edition ``editions_of`` finds (its
    descriptor), else a new Edition (its own descriptor). A person decides unclassified facets, ambiguous owner claims
    (``claims_ambiguous``), and a record that names no variant of a Printing with owned Editions."""
    owned = owned or {}
    unspecified = {"kind": "unspecified", "label": "Unspecified Variant"}
    detailed = record.get("variants_detailed")
    descriptors, ambiguous, variants = [], False, []
    if detailed is not None:
        if not isinstance(detailed, list):
            return [unspecified], True
        variants = distinct_variants(detailed)
        for item in variants:
            if not isinstance(item, dict):
                return [unspecified], True
            if any(key not in PHYSICAL_VARIANT_KEYS and key not in MUTABLE_SOURCE_KEYS for key in item):
                ambiguous = True
            descriptor = source_descriptor(item)
            if not descriptor:
                return [unspecified], True
            descriptors.append(descriptor)
        keys = [json.dumps(value, sort_keys=True) for value in descriptors]
        if len(keys) != len(set(keys)):
            raise CatalogError(f"Descriptor collision on {record.get('id')} requires review before promotion")
    if not descriptors:
        flags = record.get("variants")
        flags = flags if isinstance(flags, dict) else {}
        descriptors = [{"finish": key} for key in ("normal", "reverse", "holo") if flags.get(key) is True]
        ambiguous = any(value not in (True, False, None) for value in flags.values()) or any(
            flags.get(key) is True for key in ("firstEdition", "wPromo"))
        # TCGdex names no variant of a Printing whose owned Editions say what it has (ADR 0027).
        ambiguous = ambiguous or not descriptors and bool(owned)
        if not descriptors or ambiguous:
            descriptors.append(unspecified)
    claims = owner_claims(descriptors, owned, [*stored, *settled])
    claimed = {index for indexes in claims.values() for index in indexes}
    if variants:
        stored_by_key = {json.dumps(value, sort_keys=True): value for value in (*stored, *settled)}
        for key, index in editions_of(variants, stored, settled, owned).items():
            if key in stored_by_key:
                descriptors[index] = stored_by_key[key]
    return ([value for index, value in enumerate(descriptors) if index not in claimed],
            ambiguous or claims_ambiguous(claims))


class SetDetails(NamedTuple):
    """What a set's TCGdex record gives besides its cards: any part it gives no valid value for is None."""
    release_date: date | None
    series_id: str | None
    series_name: str | None


def user_agent() -> str:
    """How the importer and the scheduled change check identify themselves to TCGdex: PrizeCheck-catalog/1 (+<contact>),
    the contact from SCANNER_INDEX_CONTACT, else OWNER_EMAIL (as scripts/scanner_index_job.py does)."""
    contact = os.environ.get("SCANNER_INDEX_CONTACT") or os.environ.get("OWNER_EMAIL")
    return f"PrizeCheck-catalog/1 (+{contact.strip()})" if contact and contact.strip() else "PrizeCheck-catalog/1"


class TCGdexSource:
    def __init__(self, attempts: int = 12, max_backoff: float = 30):
        # The importer retries a failing request up to 12 times; the daily change check passes far fewer.
        self.attempts, self.max_backoff = attempts, max_backoff
        self.client = httpx.Client(timeout=20, follow_redirects=False, headers={"User-Agent": user_agent()},
                                   limits=httpx.Limits(max_connections=MAX_WORKERS, max_keepalive_connections=MAX_WORKERS))
        self.excluded_sets, self.excluded_ids = frozenset(), frozenset()
        # Ids the brief list gives an image, which the change check compares with the stored records (#707).
        self.imaged_ids = frozenset()

    def _response(self, url: str):
        for attempt in range(self.attempts):
            try:
                response = self.client.get(url)
                response.raise_for_status()
                return response
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
                if attempt == self.attempts - 1 or isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code < 500 and exc.response.status_code != 429:
                    raise CatalogError("TCGdex request failed") from exc
                time.sleep(min(self.max_backoff, 2 ** attempt) + random.uniform(0, 0.5))
        raise CatalogError("TCGdex request failed")

    def _get(self, url: str):
        return self._response(url).json()

    def enumerate(self) -> set[str]:
        data = self._get(BASE_URL)
        if not isinstance(data, list) or not data or len(data) > MAX_CARDS:
            raise CatalogError("Invalid English enumeration")
        ids = [item.get("id") for item in data if isinstance(item, dict)]
        if len(ids) != len(data) or any(not isinstance(value, str) or not re.fullmatch(SOURCE_ID_PATTERN, value) for value in ids):
            raise CatalogError("Invalid English source ID")
        if len(set(ids)) != len(ids):
            raise CatalogError("Duplicate English source ID")
        self.excluded_sets, self.excluded_ids = self._excluded_series()
        self.imaged_ids = frozenset(item["id"] for item in data if isinstance(item.get("image"), str)
                                    and item["image"].startswith("https://")) - self.excluded_ids
        return set(ids) - self.excluded_ids

    def _excluded_series(self) -> tuple[frozenset[str], frozenset[str]]:
        """Set and card IDs of excluded series, read from TCGdex. Any doubt fails the run."""
        root = BASE_URL.rsplit("/", 1)[0]
        set_ids, card_ids = set(), set()
        for series_id in EXCLUDED_SERIES:
            series = self._get(f"{root}/series/{series_id}")
            sets = series.get("sets") if isinstance(series, dict) and series.get("id") == series_id else None
            if not isinstance(sets, list) or not sets:
                raise CatalogError("Invalid excluded series listing")
            for item in sets:
                set_id = item.get("id") if isinstance(item, dict) else None
                if not isinstance(set_id, str) or not re.fullmatch(SOURCE_ID_PATTERN, set_id) or not set_id.strip("."):
                    raise CatalogError("Invalid excluded series listing")
                detail = self._get(f"{root}/sets/{quote(set_id, safe='-._~')}")
                cards = detail.get("cards") if isinstance(detail, dict) else None
                if (detail.get("id") if isinstance(detail, dict) else None) != set_id or not isinstance(cards, list) \
                        or not isinstance(detail.get("serie"), dict) or detail["serie"].get("id") != series_id:
                    raise CatalogError("Invalid excluded set listing")
                for card in cards:
                    if not isinstance(card, dict) or not isinstance(card.get("id"), str):
                        raise CatalogError("Invalid excluded set listing")
                    card_ids.add(card["id"])
                set_ids.add(set_id)
        return frozenset(set_ids), frozenset(card_ids)

    def set_details(self, set_ids) -> dict[str, SetDetails]:
        """Each set's TCGdex releaseDate (YYYY-MM-DD) and serie (id and name), for Catalog's newest-first order and its
        set picker's era folders (migrations 044 and 155). Best effort and never fails the run: a set whose record can't
        be read in two tries is left out, and a part the record gives no valid value for is None."""
        root = BASE_URL.rsplit("/", 1)[0]

        def detail(set_id: str) -> SetDetails | None:
            for _ in range(2):
                try:
                    response = self.client.get(f"{root}/sets/{quote(set_id, safe='-._~')}")
                    if response.status_code != 200:
                        continue
                    data = response.json()
                    if not isinstance(data, dict) or data.get("id") != set_id:
                        return None
                    value = data.get("releaseDate")
                    released = date.fromisoformat(value) if isinstance(value, str) and re.fullmatch(
                        r"\d{4}-\d{2}-\d{2}", value) else None
                    serie = data.get("serie")
                    series_id = serie.get("id") if isinstance(serie, dict) else None
                    series_name = serie.get("name") if isinstance(serie, dict) else None
                    if not (isinstance(series_id, str) and re.fullmatch(SOURCE_ID_PATTERN, series_id)
                            and isinstance(series_name, str) and series_name.isprintable()
                            and 1 <= len(series_name.strip()) <= 200):
                        series_id = series_name = None
                    return SetDetails(released, series_id, series_name.strip() if series_name else None)
                except (httpx.HTTPError, ValueError):
                    continue
            return None

        with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
            found = dict(zip(set_ids, pool.map(detail, set_ids)))
        return {set_id: value for set_id, value in found.items()
                if value is not None and (value.release_date or value.series_id)}

    def fetch(self, source_id: str) -> dict:
        response = self._response(f"{BASE_URL}/{quote(source_id, safe='-._~')}")
        data = response.json()
        if not isinstance(data, dict) or data.get("id") != source_id:
            raise CatalogError("Full record source ID mismatch")
        return data


def normalize(record: dict) -> dict:
    source_id = record.get("id")
    set_data = record.get("set")
    name = record.get("name")
    number = record.get("localId")
    if (not isinstance(source_id, str) or not isinstance(set_data, dict)
            or not isinstance(set_data.get("id"), str) or not isinstance(set_data.get("name"), str)
            or not isinstance(name, str) or not normalized_name(name)
            or not isinstance(number, (str, int)) or not str(number).strip()):
        raise CatalogError("Invalid full card record")
    name = normalized_name(name)
    descriptors, ambiguous = variant_descriptors(record)
    category = record.get("category")
    energy_type = record.get("energyType")
    if category == "Energy" and energy_type in ("Normal", "Basic"):
        basic = "supported"
    elif category == "Energy" and energy_type == "Special":
        basic = "not_basic"
    elif category == "Energy":
        basic = "unresolved"
    else:
        basic = "not_basic"
    image = record.get("image")
    return {
        "source_id": source_id, "set_id": set_data["id"], "set_name": set_data["name"],
        "collector_number": str(number), "name": name, "identity_key": card_identity_key(name),
        "search_name": name.casefold(), "image_url": image if isinstance(image, str) and image.startswith("https://") else None,
        "descriptors": descriptors,
        "ambiguous": ambiguous, "basic_energy": basic, "fingerprint": fingerprint(physical_review_evidence(record)),
        "metadata": source_metadata(record),
    }


def edition_metadata(record, descriptor, physical_conflict, stored, settled=(), owned=None):
    """Classify source lookup/quote data for one existing Edition, named by its identity ``descriptor``, without changing
    identity.

    Only the variant ``editions_of`` finds for this Edition among the Printing's ``stored``, ``settled`` and ``owned``
    Editions is attributed to it. Record-level data is printing-level evidence, and unresolved or Unspecified Editions get no quote. The one
    exception is the card's TCGplayer block, which a matched variant without its own block reads (``priced_variant``).
    """
    detailed = record.get("variants_detailed")
    detailed = distinct_variants(detailed) if isinstance(detailed, list) else []
    variants = [item for item in detailed if isinstance(item, dict)]
    index = editions_of(variants, stored, settled, owned).get(json.dumps(descriptor, sort_keys=True))
    variant = variants[index] if index is not None else {}
    if physical_conflict or descriptor.get("kind") == "unspecified" or detailed and not variant:
        correspondence = "unresolved"
    elif variant:
        correspondence = "source_candidate"
    else:
        correspondence = "printing_level"
    priced = priced_variant(record, variant) if correspondence == "source_candidate" else variant
    lookup = marketplace_candidates(priced if priced else
                                    {key: value for key, value in record.items() if key != "variants_detailed"})
    evidence = {"physical_evidence": {key: physical_review_evidence(record[key]) for key in ("id", "name", "localId", "variants")
                                      if key in record},
                "variant_evidence": physical_review_evidence(variant)}
    if isinstance(record.get("set"), dict):
        evidence["physical_evidence"]["set"] = {key: record["set"][key] for key in ("id", "name") if key in record["set"]}
    mapping_candidate = {"candidate": lookup, "correspondence": correspondence}
    card_product = card_tcgplayer_candidate(record, lookup)
    if card_product is not None:
        mapping_candidate["card_tcgplayer"] = card_product  # matching rule v5 reads it, so a change must re-evaluate the Edition
    return {
        "mapping_candidate": mapping_candidate,
        "mapping_evidence": evidence,
        "quote_candidate": priced.get("pricing", {}) if correspondence == "source_candidate" else {},
        "source_variant": {key: value for key, value in variant.items() if key not in VARIANT_QUOTE_KEYS},
        "unknown_fields": {key: value for key, value in variant.items()
                           if key not in PHYSICAL_VARIANT_KEYS and key not in MUTABLE_SOURCE_KEYS},
        "unresolved": correspondence == "unresolved",
    }


def rule_inputs(mapping_candidate):
    return rule_projection(mapping_candidate)


def inputs_moved(previous, current):
    """Whether a matching-rule input moved. A candidate that gains the card-level ID it never stored has only been enriched."""
    before, after = rule_inputs(previous), rule_inputs(current)
    if "card_tcgplayer" in after and "card_tcgplayer" not in before:
        after = {key: value for key, value in after.items() if key != "card_tcgplayer"}
    return before != after


def store_source_metadata(conn, printing_id, record, physical_conflict=False, identity_flags=(), context=None):
    """Retain source candidates without approving a physical or target match.

    Unchanged rows are not rewritten. Changed lookup candidates advance mapping revisions;
    a changed candidate then re-evaluates marketplace state, and a changed export candidate
    (or a queued identity review) re-evaluates Live state. A pre-existing default row
    (empty candidate) is initial: it is neither a contradiction nor a revision bump.
    """
    context = context or TargetContext(conn)
    metadata = source_metadata(record)
    changed = conn.execute("""INSERT INTO catalog_printing_metadata AS m
      (printing_id,source_record,unknown_fields,export_candidate)
      VALUES (%s,%s,%s,%s) ON CONFLICT(printing_id) DO UPDATE SET
      source_record=EXCLUDED.source_record,unknown_fields=EXCLUDED.unknown_fields,
      export_candidate=EXCLUDED.export_candidate,
      live_revision=m.live_revision+CASE WHEN m.export_candidate<>'{}'::jsonb
        AND m.export_candidate IS DISTINCT FROM EXCLUDED.export_candidate THEN 1 ELSE 0 END,
      updated_at=now()
      WHERE (m.source_record,m.unknown_fields,m.export_candidate)
        IS DISTINCT FROM (EXCLUDED.source_record,EXCLUDED.unknown_fields,EXCLUDED.export_candidate)
      RETURNING m.printing_id""",
                           (printing_id, json.dumps(metadata["source_record"]), json.dumps(metadata["unknown_fields"]),
                            json.dumps(metadata["export_candidate"]))).fetchone()
    if changed or identity_flags or context.waiting(printing_id):
        refresh_printing(conn, context, printing_id)
    updated = []
    stored_editions = conn.execute(f"""SELECT e.id,e.descriptor_key,e.descriptor,m.mapping_candidate AS previous,
      {OWNER_SETTLED} AS settled,{OWNER_APPROVED} AS owned
      FROM catalog_edition e LEFT JOIN catalog_edition_metadata m ON m.edition_id=e.id WHERE e.printing_id=%s""",
                                   (printing_id,)).fetchall()
    stored, settled, owned = matching_inputs(stored_editions)
    for edition in stored_editions:
        # An owned Edition is named by its identity: a correction rewrote its descriptor (ADR 0027).
        identity = json.loads(edition["descriptor_key"]) if edition["owned"] else edition["descriptor"]
        item = edition_metadata(record, identity, physical_conflict, stored, settled, owned)
        # Quotes are keyed on the mapping revision, so it moves only when a matching-rule input moved. No rule reads an
        # owned Edition's candidate.
        previous = edition["previous"]
        bump = int(bool(previous) and not edition["owned"] and inputs_moved(previous, item["mapping_candidate"]))
        row = conn.execute("""INSERT INTO catalog_edition_metadata AS m
          (edition_id,mapping_candidate,mapping_evidence,quote_candidate,source_variant,unknown_fields)
          VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT(edition_id) DO UPDATE SET
          mapping_candidate=EXCLUDED.mapping_candidate,mapping_evidence=EXCLUDED.mapping_evidence,
          quote_candidate=EXCLUDED.quote_candidate,source_variant=EXCLUDED.source_variant,unknown_fields=EXCLUDED.unknown_fields,
          mapping_revision=m.mapping_revision+%s,
          updated_at=now()
          WHERE (m.mapping_candidate,m.mapping_evidence,m.quote_candidate,m.source_variant,m.unknown_fields)
            IS DISTINCT FROM (EXCLUDED.mapping_candidate,EXCLUDED.mapping_evidence,EXCLUDED.quote_candidate,
                              EXCLUDED.source_variant,EXCLUDED.unknown_fields)
          RETURNING m.edition_id""",
                           (edition["id"], json.dumps(item["mapping_candidate"]), json.dumps(item["mapping_evidence"]),
                            json.dumps(item["quote_candidate"]), json.dumps(item["source_variant"]),
                            json.dumps(item["unknown_fields"]), bump)).fetchone()
        if row:
            updated.append(row["edition_id"])
    refresh_editions(conn, context, updated)


REVIEW_PHYSICAL_FIELDS = ("name", "set_id", "set_name", "collector_number", "descriptors", "basic_energy")


def review_physical(candidate):
    """Physical correspondence shown for review; display/scan URLs and derived flags are excluded."""
    return physical_review_evidence({key: candidate.get(key) for key in REVIEW_PHYSICAL_FIELDS})


class PreviousRecords:
    """Lazily read the previous generation's retained raw records for legacy review keys."""

    def __init__(self, conn, generation_id):
        self.conn, self.generation_id, self.records = conn, generation_id, None

    def get(self, source_id):
        if self.records is None:
            self.records = {}
            row = self.conn.execute("SELECT raw_gzip FROM catalog_generation WHERE id=%s",
                                    (self.generation_id,)).fetchone() if self.generation_id else None
            try:
                values = json.loads(gzip.decompress(row["raw_gzip"])) if row else []
            except (OSError, EOFError, ValueError):
                values = []
            self.records = {value.get("id"): value for value in values if isinstance(value, dict)}
        return self.records.get(source_id)


def review_fingerprint(candidate, record, existing, reviews, previous_records):
    """Choose the review key for one source record without creating duplicate reviews.

    Current keys hash physical evidence only. Historical importers hashed the raw
    payload (including quotes), so an existing key is reused when it is the raw
    hash of this record, when the previous generation's key covered physically
    identical evidence, or when stored candidate evidence shows the same physical
    correspondence. Decided reviews are reused too, so their decisions persist.
    """
    current = candidate["fingerprint"]
    keys = {review["source_fingerprint"] for review in reviews}
    if not keys or current in keys:
        return current
    if fingerprint(record) in keys:
        return fingerprint(record)
    if existing and existing["source_fingerprint"] in keys:
        previous = previous_records.get(candidate["source_id"])
        if previous is not None and fingerprint(physical_review_evidence(previous)) == current:
            return existing["source_fingerprint"]
    physical = review_physical(candidate)
    for review in reviews:
        if review["candidate"] and review_physical(review["candidate"]) == physical:
            return review["source_fingerprint"]
    return current


def get_or_insert(conn, select, select_args, insert, insert_args):
    """Return an existing immutable identity row without rewriting it on every import."""
    row = conn.execute(select, select_args).fetchone()
    if not row:
        row = conn.execute(insert, insert_args).fetchone() or conn.execute(select, select_args).fetchone()
    return row["id"]


def _progress(conn, run_id: UUID, phase: str, **counts):
    fields = ["phase = %s", f"lease_until = now() + {LEASE_INTERVAL_SQL}"]
    values = [phase]
    for key, value in counts.items():
        fields.append(f"{key} = %s")
        values.append(value)
    conn.execute(f"UPDATE catalog_run SET {', '.join(fields)} WHERE id = %s", (*values, run_id))
    conn.commit()


class RunnerBusy(CatalogError):
    pass


def claim_run(conn, run_id: UUID) -> UUID | None:
    # The session lock outlives progress commits and publication transactions.
    if not conn.execute("SELECT pg_try_advisory_lock(914703) AS acquired").fetchone()["acquired"]:
        conn.rollback()
        raise RunnerBusy("Catalog importer already running")
    conn.commit()
    with conn.transaction():
        row = conn.execute(f"""SELECT id FROM catalog_run WHERE id=%s AND outcome IS NULL
          AND phase='{PHASE_QUEUED}' FOR UPDATE""", (run_id,)).fetchone()
        if not row:
            conn.execute("SELECT pg_advisory_unlock(914703)")
            return None
        conn.execute(f"UPDATE catalog_run SET phase='{PHASE_ENUMERATING}', lease_until=now()+{LEASE_INTERVAL_SQL} WHERE id=%s", (run_id,))
    return run_id


# The Card Identity of a new Printing. A Card Identity merged by review keeps its key, so a new Printing with that key
# joins the surviving identity (migration 037).
IDENTITY_UPSERT = """INSERT INTO catalog_identity(identity_key,display_name) VALUES (%s,%s)
  ON CONFLICT(identity_key) DO UPDATE SET identity_key=EXCLUDED.identity_key RETURNING coalesce(merged_into,id) AS id"""


def rederive_card_attributes(conn) -> int:
    """Re-derive every Printing's card attributes, and the Reprint Groups of the active catalog generation, from their
    stored source records, fetching nothing, and then every Pokémon's evolution root (migration 043). All of it happens in
    one transaction, so the attribute revision advances at most once; the roots never advance it.

    For ``scripts/derive_card_attributes.py``. It holds the importer's lock, so it never interleaves with an import;
    RunnerBusy means an import is running. Returns the number of Printings whose attributes changed.
    """
    if not conn.execute("SELECT pg_try_advisory_lock(914703) AS acquired").fetchone()["acquired"]:
        conn.rollback()
        raise RunnerBusy("Catalog importer already running")
    conn.commit()
    try:
        with conn.transaction():
            # Lock order, as in an import and an attribute decision: the public clock first. Changed attributes and
            # Reprint Groups re-stamp their Printings' public format facts (migration 036), which takes the clock.
            conn.execute("SELECT catalog_begin_correction()")
            changed = refresh_card_attributes(conn)
            refresh_reprint_groups(conn)
            # Evolution roots follow evolves from through the re-derived attributes; they are not attributes (migration 043).
            # Not contained: this script exists to rebuild the roots, so a failure must fail it.
            refresh_evolution_roots(conn, contain=False)
            return changed
    finally:
        conn.execute("SELECT pg_advisory_unlock(914703)")
        conn.commit()


def _fetch_records(conn, run_id: UUID, source, first) -> dict:
    """Fetch every enumerated full record on the thread pool, reporting progress."""
    records = {}
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        remaining = iter(sorted(first))
        pending = {}
        for source_id in remaining:
            pending[pool.submit(source.fetch, source_id)] = source_id
            if len(pending) == MAX_WORKERS:
                break
        while pending:
            done, _ = wait(pending, return_when=FIRST_COMPLETED)
            for future in done:
                source_id = pending.pop(future)
                records[source_id] = future.result()
                if not isinstance(records[source_id], dict) or records[source_id].get("id") != source_id:
                    raise CatalogError("Full record source ID mismatch")
                if len(records) % 50 == 0:
                    _progress(conn, run_id, PHASE_FETCHING, fetched_count=len(records))
                next_id = next(remaining, None)
                if next_id is not None:
                    pending[pool.submit(source.fetch, next_id)] = next_id
    return records


def _validate_records(conn, run_id: UUID, source, first, records) -> list:
    """Normalize the fetched records and refuse excluded, duplicate or suddenly missing source IDs."""
    _progress(conn, run_id, PHASE_VALIDATING, fetched_count=len(records))
    second = source.enumerate()
    if first != second:
        raise CatalogError("English enumeration changed during the run")
    normalized = [normalize(records[source_id]) for source_id in sorted(first)]
    excluded_sets = getattr(source, "excluded_sets", frozenset())
    if any(item["set_id"] in excluded_sets for item in normalized):
        raise CatalogError("Excluded-series record outside its set listing")
    refs = [(item["set_id"], item["collector_number"]) for item in normalized]
    if len(set(refs)) != len(refs):
        raise CatalogError("Duplicate set and collector reference")
    # Printings of an excluded series are withdrawn on purpose, so they are not a source drop.
    previous_ids={row['source_id'] for row in conn.execute("""SELECT gp.source_id
      FROM catalog_generation_printing gp JOIN catalog_printing p ON p.id=gp.printing_id
      WHERE gp.generation_id=(SELECT active_generation FROM catalog_state WHERE singleton)
        AND p.source='tcgdex' AND NOT gp.tombstoned""").fetchall()}-getattr(source,"excluded_ids",frozenset())
    if previous_ids and len(previous_ids-first)>len(previous_ids)*0.01:
        raise CatalogError('English source ID count dropped by more than 1%')
    return normalized


def _set_details(source, normalized) -> dict:
    """Read each set's release date and series from the source, best effort."""
    # Each set's release date and series (migrations 044 and 155), read before the promotion transaction. A source
    # without the method (the test sources) dates nothing.
    detailing = getattr(source, "set_details", None)
    try:
        details = detailing(sorted({item["set_id"] for item in normalized})) if detailing else {}
    except Exception as error:  # These are best effort: an import never fails for them.
        logging.getLogger(__name__).warning("Set details unavailable: %s", type(error).__name__)
        details = {}
    return details


def _build_raw(records, first) -> bytes:
    """Compress the raw generation and refuse one over the configured size."""
    raw = gzip.compress(json.dumps([records[key] for key in sorted(first)], ensure_ascii=False, separators=(",", ":")).encode(), mtime=0)
    limit = int(os.environ.get("CATALOG_RAW_MAX_BYTES", "100000000"))
    if len(raw) > limit:
        raise CatalogError("Raw generation exceeds configured capacity gate")
    return raw


# The Editions each import carries as they were (missing-card approvals and owner-approved Editions), of ``e``.
CARRIED = f"""(EXISTS (SELECT 1 FROM catalog_override co WHERE co.edition_id=e.id AND co.action='approve_edition')
  OR {OWNER_APPROVED})"""


def _promote(conn, run_id: UUID, first, records, normalized, set_details, raw, before_promotion) -> None:
    """Promote the run to the active generation in one transaction."""
    with conn.transaction():
        state = conn.execute("SELECT active_generation FROM catalog_state WHERE singleton FOR UPDATE").fetchone()
        # Take the commit-ordered public revision before any metadata row is touched.
        conn.execute("SELECT catalog_begin_correction()")
        targets = TargetContext(conn)
        targets.prime_claims(item["metadata"]["export_candidate"] for item in normalized)
        old_id = state["active_generation"]
        conn.execute("INSERT INTO catalog_generation(id,source_count,raw_gzip,raw_sha256) VALUES (%s,%s,%s,%s)",
                     (run_id, len(first), raw, hashlib.sha256(raw).hexdigest()))
        if set_details:
            conn.execute("""INSERT INTO catalog_generation_set(generation_id,set_id,release_date,series_id,series_name)
              SELECT %s,t.set_id,t.released,t.series_id,t.series_name
              FROM unnest(%s::text[],%s::date[],%s::text[],%s::text[]) AS t(set_id,released,series_id,series_name)""",
                         (run_id, list(set_details), [d.release_date for d in set_details.values()],
                          [d.series_id for d in set_details.values()], [d.series_name for d in set_details.values()]))
        # Each set's printed card count (migration 150), from the records just fetched.
        insert_set_counts(conn, run_id, set_counts(records.values()))
        if before_promotion:
            before_promotion()
        old = {}
        if old_id:
            old = {row["source_id"]: row for row in conn.execute(
                "SELECT gp.*, p.identity_id FROM catalog_generation_printing gp JOIN catalog_printing p ON p.id=gp.printing_id WHERE gp.generation_id=%s", (old_id,)).fetchall()}
        # Bulk reads keep promotion to a constant number of lookups per catalog table.
        prior_reviews = {}
        for review in conn.execute("SELECT * FROM catalog_review ORDER BY created_at,id"):
            prior_reviews.setdefault(review["source_id"], []).append(review)
        linked_sources = {row["source_id"] for row in conn.execute("SELECT source_id FROM catalog_source_reference")}
        displays = {row["printing_id"]: row for row in conn.execute("SELECT * FROM catalog_printing_display")}
        manual_matches, old_descriptors, stored_descriptors = {}, {}, {}
        if old_id:
            for row in conn.execute("""SELECT gp.printing_id,gp.set_id,gp.display_name,gp.set_name,gp.collector_number
              FROM catalog_generation_printing gp JOIN catalog_printing p ON p.id=gp.printing_id
              WHERE gp.generation_id=%s AND p.source='manual' ORDER BY gp.printing_id""", (old_id,)):
                manual_matches.setdefault((row["set_id"].lower(), row["collector_number"].lower()), []).append(row)
            # The import carries owner-approved Editions itself, so no variant of theirs is ever lost.
            for row in conn.execute(f"""SELECT ge.printing_id,e.descriptor
              FROM catalog_generation_edition ge JOIN catalog_edition e ON e.id=ge.edition_id
              WHERE ge.generation_id=%s AND ge.active
                AND NOT EXISTS (SELECT 1 FROM catalog_override co WHERE co.edition_id=e.id) AND NOT {OWNER_APPROVED}""",
                                    (old_id,)):
                old_descriptors.setdefault(row["printing_id"], set()).add(json.dumps(row["descriptor"], sort_keys=True))
            # Every Edition a Printing has, split as store_source_metadata splits them, so both find the same Editions.
            editions = {}
            for row in conn.execute(f"""SELECT e.printing_id,e.descriptor_key,e.descriptor,
              {OWNER_SETTLED} AS settled,{OWNER_APPROVED} AS owned FROM catalog_edition e
              JOIN catalog_generation_printing gp ON gp.printing_id=e.printing_id WHERE gp.generation_id=%s""", (old_id,)):
                editions.setdefault(row["printing_id"], []).append(row)
            stored_descriptors = {printing_id: matching_inputs(rows) for printing_id, rows in editions.items()}
        previous_records = PreviousRecords(conn, old_id)
        for item in normalized:
            source_id = item["source_id"]
            existing = old.get(source_id)
            candidate=dict(item)
            source_reviews = prior_reviews.get(source_id, [])
            item["fingerprint"] = review_fingerprint(candidate, records[source_id], existing, source_reviews, previous_records)
            same_reviews = {review["kind"]: review for review in source_reviews if review["source_fingerprint"] == item["fingerprint"]}
            # A decided review for this exact source value is settled: it no longer contradicts the Printing.
            decided = {kind for kind, review in same_reviews.items() if review["status"] not in ("pending", *AUTO_STATUSES)}
            reference_changed = name_changed = False

            identity_flags = set()
            raised = set()

            def queue_review(kind, detail, evidence, printing_id):
                raised.add(kind)
                if kind in IDENTITY_REVIEW_KINDS:
                    identity_flags.add(kind)
                # Decided reviews keep their provenance. A pending review gains
                # evidence only when legacy rows lack it or the physical candidate
                # differs; quote churn never rewrites what a reviewer is viewing.
                prior = same_reviews.get(kind)
                if prior is None:
                    conn.execute("""INSERT INTO catalog_review(printing_id,source_id,kind,source_fingerprint,detail,candidate)
                      VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                      (printing_id, source_id, kind, item["fingerprint"], detail, json.dumps(evidence)))
                else:
                    if prior["status"] in AUTO_STATUSES:
                        reopen_review(conn, prior)
                        prior["status"] = "pending"
                if prior is not None and prior["status"] == "pending" and ("metadata" not in prior["candidate"] or
                                                       review_physical(prior["candidate"]) != review_physical(evidence)):
                    conn.execute("UPDATE catalog_review SET candidate=%s WHERE id=%s AND status='pending'",
                                 (json.dumps(evidence), prior["id"]))

            if old_id and source_id not in linked_sources:
                matches = manual_matches.get((item["set_id"].lower(), item["collector_number"].lower()))
                if matches:
                    match_candidate={**candidate,'manual_printing_ids':[str(row['printing_id']) for row in matches],
                      'manual_printings':[{'id':str(row['printing_id']),'name':row['display_name'],'set_name':row['set_name'],'collector_number':row['collector_number']} for row in matches]}
                    queue_review('source_match', 'Possible match to a reviewed manual Printing; physical confirmation required',
                                 match_candidate, existing['printing_id'] if existing else None)
            if existing:
                established = displays.get(existing['printing_id'])
                if established and (established['set_id'] != item['set_id'] or
                                    established['collector_number'] != item['collector_number']):
                    queue_review('reference_change', 'Source set or collector number changed; physical Printing review required',
                                 candidate, existing['printing_id'])
                    for field in ('set_id','set_name','collector_number','image_url'):
                        item[field] = established[field]
                    item['basic_energy'] = existing['basic_energy']
                    # A recycled source reference cannot create Editions on
                    # the established physical Printing while review is pending.
                    item['ambiguous'] = True
                    reference_changed = True
            if existing and existing["display_name"] != item["name"]:
                item["name"] = existing["display_name"]
                item["search_name"] = existing["search_name"]
                queue_review('name_change', 'Source name changed; identity review required', candidate, existing["printing_id"])
                name_changed = True
            if existing and old_id:
                item['descriptors'], ambiguous = variant_descriptors(records[source_id], *stored_descriptors.get(existing['printing_id'], ()))
                new_descriptors={json.dumps(d,sort_keys=True) for d in item['descriptors']}
                if ambiguous or old_descriptors.get(existing['printing_id'], set())-new_descriptors:item['ambiguous']=True
            if item["ambiguous"]:
                queue_review('variant_ambiguity', 'Variant flags require review', candidate,
                             existing["printing_id"] if existing else None)
            settle_source_reviews(conn, source_reviews, item["fingerprint"], raised)
            identity_id = existing["identity_id"] if existing else conn.execute(
              IDENTITY_UPSERT, (item["identity_key"], item["identity_key"])).fetchone()["id"]
            printing_id = existing["printing_id"] if existing else get_or_insert(conn,
              "SELECT id FROM catalog_printing WHERE source_id=%s", (source_id,),
              """INSERT INTO catalog_printing(source,source_id,identity_id) VALUES ('tcgdex',%s,%s)
              ON CONFLICT(source_id) DO NOTHING RETURNING id""", (source_id, identity_id))
            if not existing:
                conn.execute("UPDATE catalog_review SET printing_id=%s WHERE source_id=%s AND source_fingerprint=%s AND printing_id IS NULL",(printing_id,source_id,item['fingerprint']))
            conn.execute("""INSERT INTO catalog_generation_printing
              (generation_id,printing_id,source_id,set_id,set_name,collector_number,display_name,search_name,image_url,source_fingerprint,basic_energy)
              VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
              (run_id, printing_id, source_id, item["set_id"], item["set_name"], item["collector_number"],
               item["name"], item["search_name"], item["image_url"], item["fingerprint"], item["basic_energy"]))
            if item['ambiguous'] and existing:
                # Pending physical ambiguity cannot withdraw established Editions. Carried Editions are carried below.
                conn.execute(f"""INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active)
                  SELECT %s,ge.edition_id,ge.printing_id,ge.active FROM catalog_generation_edition ge
                  JOIN catalog_edition e ON e.id=ge.edition_id
                  WHERE ge.generation_id=%s AND ge.printing_id=%s AND NOT {CARRIED} ON CONFLICT DO NOTHING""",
                  (run_id,old_id,printing_id))
                item['descriptors']=[]
            if not existing and any(item['metadata']['unknown_fields']['variants']):
                # Unknown physical facets are retained in review/source data,
                # never admitted automatically into a new Edition identity.
                item['descriptors'] = [{"kind": "unspecified", "label": "Unspecified Variant"}]
            for descriptor in item["descriptors"]:
                descriptor_key = json.dumps(descriptor, sort_keys=True)
                edition_id = get_or_insert(conn,
                  "SELECT id FROM catalog_edition WHERE printing_id=%s AND descriptor_key=%s", (printing_id, descriptor_key),
                  """INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor) VALUES (%s,%s,%s)
                  ON CONFLICT(printing_id,descriptor_key) DO NOTHING RETURNING id""",
                  (printing_id, descriptor_key, json.dumps(descriptor)))
                conn.execute("INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id) VALUES (%s,%s,%s)",
                             (run_id, edition_id, printing_id))
            if old_id:
                # Owner-approved Editions (missing-card approvals and Edition proposals) are carried as they were. A
                # tombstone withdrew them with their Printing, so they return with it; a replaced one is withdrawn again
                # below.
                conn.execute(f"""INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active)
                  SELECT %s,ge.edition_id,ge.printing_id,ge.active OR gp.tombstoned FROM catalog_generation_edition ge
                  JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
                  JOIN catalog_edition e ON e.id=ge.edition_id WHERE ge.generation_id=%s AND ge.printing_id=%s AND {CARRIED}
                  ON CONFLICT(generation_id,edition_id) DO NOTHING""", (run_id, old_id, printing_id))
            physical_conflict = (item['ambiguous'] and 'variant_ambiguity' not in decided
                                 or name_changed and 'name_change' not in decided
                                 or reference_changed and 'reference_change' not in decided)
            store_source_metadata(conn, printing_id, records[source_id], physical_conflict, identity_flags, targets)
        for source_id, prior in old.items():
            if source_id not in first:
                if source_id.startswith("manual:"):
                    # Owner-reviewed records remain active across full source pulls.
                    # Possible later source matches are a separate owner review.
                    conn.execute("""INSERT INTO catalog_generation_printing
                      (generation_id,printing_id,source_id,set_id,set_name,collector_number,display_name,search_name,image_url,source_fingerprint,basic_energy,tombstoned)
                      VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,false)""",
                      (run_id, prior["printing_id"], source_id, prior["set_id"], prior["set_name"], prior["collector_number"],
                       prior["display_name"], prior["search_name"], prior["image_url"], prior["source_fingerprint"], prior["basic_energy"]))
                    conn.execute("""INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active)
                      SELECT %s,edition_id,printing_id,active FROM catalog_generation_edition
                      WHERE generation_id=%s AND printing_id=%s""", (run_id, old_id, prior["printing_id"]))
                    continue
                conn.execute("""INSERT INTO catalog_generation_printing
                  (generation_id,printing_id,source_id,set_id,set_name,collector_number,display_name,search_name,image_url,source_fingerprint,basic_energy,tombstoned)
                  VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,true)""",
                  (run_id, prior["printing_id"], source_id, prior["set_id"], prior["set_name"], prior["collector_number"],
                   prior["display_name"], prior["search_name"], prior["image_url"], prior["source_fingerprint"], prior["basic_energy"]))
                conn.execute("""INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active)
                  SELECT %s,edition_id,printing_id,false FROM catalog_generation_edition WHERE generation_id=%s AND printing_id=%s""",
                  (run_id, old_id, prior["printing_id"]))
        conn.execute("""UPDATE catalog_generation_edition ge SET active=false
          FROM catalog_edition_replacement er WHERE ge.generation_id=%s AND ge.edition_id=er.edition_id""",(run_id,))
        # Every Printing's card attributes are re-derived from the source records stored above, so a change
        # to the derivation rules also reaches records that did not change.
        refresh_card_attributes(conn)
        # Reprint Groups of this generation's Printings, from the same stored source records. Attribute and group
        # changes in this transaction advance the attribute revision once.
        refresh_reprint_groups(conn, run_id)
        # Each Pokémon's evolution root, from the evolves from just derived (migration 043). Advances no revision.
        # Contained: the roots are derived data, so a failure must not abort the import that stored its generation.
        refresh_evolution_roots(conn, contain=True)
        conn.execute("UPDATE catalog_state SET active_generation=%s, revision=revision+1, last_success=now() WHERE singleton", (run_id,))
        conn.execute(f"UPDATE catalog_run SET phase='{PHASE_COMPLETE}', outcome='{OUTCOME_SUCCEEDED}', finished_at=now(), lease_until=NULL WHERE id=%s", (run_id,))
        # Keep current and previous successful compressed raw generations.
        conn.execute("""DELETE FROM catalog_generation WHERE id NOT IN (
          SELECT id FROM catalog_generation ORDER BY imported_at DESC LIMIT 2)""")
        db_limit = os.environ.get("CATALOG_DB_MAX_BYTES")
        if db_limit:
            database_bytes = conn.execute("SELECT pg_database_size(current_database()) AS size").fetchone()["size"]
            if database_bytes > int(db_limit):
                raise CatalogError("Catalog exceeds configured database capacity gate")
        refresh_generation_statistics(conn)


def _publish_after_commit(conn, run_id: UUID, source) -> None:
    """Rebuild Format Standing, publish the public catalog and bind prices once the import is committed."""
    # The import is committed. Stored Format Standing is keyed by the catalog and attribute revisions, so every
    # Format is stale now: rebuild it before the unbounded delivery below. Best effort; the next reader rebuilds.
    rebuild_stale_best_effort()
    # Public catalog records are a derived copy: a failure
    # here is reported and recoverable by backfill, never a failed or rolled-back run.
    publish_catalog_best_effort(conn)
    # Bind the new verified Editions to their product subtype (ADR 0019). Logged, never raises.
    rebind_best_effort()


def execute_run(conn, run_id: UUID, source=None, before_promotion=None):
    try:
        source = source or TCGdexSource()
        first = source.enumerate()
        _progress(conn, run_id, PHASE_FETCHING, enumerated_count=len(first))
        records = _fetch_records(conn, run_id, source, first)
        normalized = _validate_records(conn, run_id, source, first, records)
        set_details = _set_details(source, normalized)
        raw = _build_raw(records, first)
        _progress(conn, run_id, PHASE_PROMOTING, validated_count=len(normalized))
        _promote(conn, run_id, first, records, normalized, set_details, raw, before_promotion)
        _publish_after_commit(conn, run_id, source)
    except BaseException as exc:
        conn.rollback()
        safe = str(exc) if isinstance(exc, CatalogError) else "Catalog import failed; start a new pull"
        conn.execute(f"UPDATE catalog_run SET phase='{PHASE_FAILED}', outcome='{OUTCOME_FAILED}', error=%s, finished_at=now(), lease_until=NULL WHERE id=%s AND outcome IS NULL", (safe[:180], run_id))
        conn.commit()
        raise
    finally:
        try:
            if isinstance(source, TCGdexSource):
                source.client.close()
        finally:
            if not conn.closed:
                conn.rollback()
                conn.execute("SELECT pg_advisory_unlock(914703)")
                conn.commit()
    # Finish or apply this release's catalog rules (ADR 0021); never raises. Success path only, after runner lock 914703
    # is released, so a long rollout never blocks the next catalog run.
    from . import rule_rollout
    rule_rollout.resume()
