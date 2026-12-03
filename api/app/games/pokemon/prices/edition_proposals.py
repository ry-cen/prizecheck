"""Editions proposed from TCGplayer price subtypes, for the owner to approve or reject (#705).

TCGdex is the only source of Edition variants, so a new set whose TCGdex data is incomplete misses Editions or labels a
finish wrongly, and those Editions go unpriced. TCGplayer lists each product's price subtypes (the TCGCSV rows). When a
verified Edition's product offers a Normal, Holofoil or Reverse Holofoil subtype that no Edition of its Printing takes,
``propose`` names the fix:

* ``correct_finish``: the one Edition on the product that binds nothing because its finish is not offered (TCGdex says
  normal, TCGplayer sells the card only as Holofoil and Reverse Holofoil) takes the finish of the one Normal or Holofoil
  subtype nothing takes. Approval rewrites the Edition's ``descriptor`` to that finish (ADR 0027); its id, identity
  (``descriptor_key``), public reference, holdings and mapping stay as they are, so every reader shows the new finish
  and the binding prices it from that subtype.
* ``add_edition``: an offered subtype whose finish no Edition of the Printing has becomes a new Edition, the sibling's
  descriptor with that finish, mapped to the same product.

Proposals are derived on every read from the catalog and the TCGCSV rows and are never stored. Only the owner's
decision is stored (``edition_proposal_decision``), one per proposal key, so nothing changes without it and a rejected
proposal does not come back. An approved addition is an owner-approved missing-card Edition (report and catalog
override, as ``missing_cards.decide_report`` writes), with a maintainer mapping to the product. An Edition an approved
decision names is ``catalog_targets.OWNER_APPROVED``: the owner owns it, so the import carries it, takes the TCGdex
variant it claims (``catalog.owner_claims``) as that Edition, and never re-evaluates its mapping (ADR 0027). The next
binding pass prices both kinds.
"""
import hashlib
import hmac
import json
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.inventory.holdings import fail
from app.db import connect
from app.identity import require_owner, verified_user

from ..catalog.catalog import facets
from ..catalog.public_catalog import publish_catalog_best_effort
from .catalog_targets import MatchingRulesV3, is_unspecified
from .price_binding import spawn_rebind, sub_type_for

router = APIRouter()

LOCK_TIMEOUT = "5s"
# The subtypes a proposal can name, with the finish each one prices. Vintage subtypes (1st Edition, Unlimited) and
# anything else TCGplayer lists stay with the metadata review.
SUBTYPE_FINISH = {"Normal": "normal", "Holofoil": "holo", "Reverse Holofoil": "reverse"}
CORRECTABLE = ("normal", "holo")
Kind = Literal["correct_finish", "add_edition"]
# The evidence a decision binds to, with each offered subtype's name.
DIGEST_FIELDS = {"key", "kind", "edition_id", "descriptor", "sibling_descriptor", "product_id", "sub_type_name"}


# ---------------------------------------------------------------- pure detection


@dataclass(frozen=True)
class Edition:
    """One active Edition of a Printing as detection reads it."""
    id: UUID
    descriptor: dict
    product_id: int | None  # the verified mapping's product, else None


@dataclass(frozen=True)
class Proposal:
    kind: Kind
    printing_id: UUID
    product_id: int
    sub_type_name: str
    # correct_finish: the Edition corrected. add_edition: the verified sibling whose product and descriptor it copies.
    edition_id: UUID
    # correct_finish: that Edition's descriptor with the corrected finish. add_edition: the new Edition's descriptor.
    descriptor: dict

    @property
    def key(self) -> str:
        return proposal_key(self.printing_id, self.product_id, self.sub_type_name)


def proposal_key(printing_id, product_id, sub_type_name) -> str:
    return f"{printing_id}:{product_id}:{sub_type_name}"


def plain_finish(descriptor) -> str | None:
    """The finish of a descriptor that names only a finish (and the standard size), else None.

    Stamps, foils, subtypes, other sizes and the Unspecified Variant are special Editions a proposal never touches."""
    plain = MatchingRulesV3.plain(descriptor)
    if not isinstance(plain, dict) or is_unspecified(plain) or set(plain) - {"type", "finish", "size"}:
        return None
    if ("type" in plain) == ("finish" in plain) or plain.get("size", "standard") != "standard":
        return None
    finish = plain.get("type", plain.get("finish"))
    return finish if finish in ("normal", "holo", "reverse") else None


def with_finish(descriptor, finish) -> dict:
    """The sibling's descriptor, its lookup identity set aside, naming ``finish`` under the same key."""
    plain = MatchingRulesV3.plain(descriptor)
    return {**plain, "type" if "type" in plain else "finish": finish}


def corrected(descriptor, finish) -> dict:
    """``descriptor`` naming ``finish`` under the same key, every other key kept as it is."""
    return {**descriptor, "type" if "type" in descriptor else "finish": finish}


def propose(printing_id, editions: list[Edition], offered: dict[int, frozenset[str]],
            rows: list[dict] = ()) -> list[Proposal]:
    """The proposals for one Printing: its active Editions, per product the subtypes TCGCSV lists, and every Edition
    row of the Printing, active or not, as {descriptor_key, descriptor}. Pure.

    No proposal adds a finish an Edition row shows (``catalog.facets``) or a key an Edition row holds, and each finish is
    proposed at most once per Printing, so collectors never see a finish twice and every proposal can be approved. A Printing with a labelled Edition (a missing-card approval
    names its finish in words, such as "Reverse Holo") gets none: its finishes are a person's to read."""
    if any(isinstance(row["descriptor"], dict) and "label" in row["descriptor"] and not is_unspecified(row["descriptor"])
           for row in rows):
        return []
    presented = {facets(row["descriptor"]) for row in rows}
    keys = {row["descriptor_key"] for row in rows}
    proposals = []
    finishes = {plain_finish(edition.descriptor) for edition in editions} - {None}
    for product_id in sorted(offered):
        names = offered[product_id]
        on_product = [edition for edition in editions if edition.product_id == product_id]
        if not on_product:
            continue
        bound = {edition.id: sub_type_for(edition.descriptor, names) for edition in on_product}
        bound_names = {sub for sub, _ in bound.values() if sub}
        free = [name for name in SUBTYPE_FINISH if name in names and name not in bound_names]
        misfiled = [edition for edition in on_product if bound[edition.id] == (None, "uncovered_variant")
                    and plain_finish(edition.descriptor) in CORRECTABLE]
        swaps = [name for name in free if SUBTYPE_FINISH[name] in CORRECTABLE]
        if len(misfiled) == 1 and len(swaps) == 1:
            finish = SUBTYPE_FINISH[swaps[0]]
            descriptor = corrected(misfiled[0].descriptor, finish)
            # Collectors would see that finish twice if another Edition row already shows it.
            if finish not in finishes and facets(descriptor) not in presented:
                proposals.append(Proposal("correct_finish", printing_id, product_id, swaps[0], misfiled[0].id, descriptor))
                finishes.add(finish)
        if misfiled:
            # A misfiled Edition is the card those subtypes price; a new Edition beside it would be a second copy of it.
            free = [name for name in free if name not in swaps]
        sibling = next((edition for edition in on_product if plain_finish(edition.descriptor)), None)
        for name in free:
            finish = SUBTYPE_FINISH[name]
            if sibling is None or finish in finishes:
                continue  # an Edition with this finish exists: mapping it is the metadata review's job
            descriptor = with_finish(sibling.descriptor, finish)
            if facets(descriptor) in presented or json.dumps(descriptor, sort_keys=True) in keys:
                # An Edition row already shows this finish (restoring it is the catalog review's job), or holds this
                # key: a corrected Edition's identity, which no second Edition can take.
                continue
            proposals.append(Proposal("add_edition", printing_id, product_id, name, sibling.id, descriptor))
            finishes.add(finish)
    return proposals


# ---------------------------------------------------------------- views


class OfferedSubtype(BaseModel):
    sub_type_name: str
    market_price: str | None


class ProposalView(BaseModel):
    key: str
    kind: Kind
    printing_id: UUID
    edition_id: UUID
    name: str
    set_id: str
    collector_number: str
    descriptor: dict
    sibling_descriptor: dict
    product_id: int
    product_name: str | None
    product_number: str | None
    group_id: int | None
    sub_type_name: str
    offered: list[OfferedSubtype]


class ProposalSetSummary(BaseModel):
    set_id: str
    set_name: str
    corrections: int
    additions: int


class ProposalSetView(BaseModel):
    set_id: str
    set_name: str
    proposals: list[ProposalView]
    evidence_digest: str


class ProposalDecisionInput(BaseModel):
    model_config = {"extra": "forbid"}
    decision: Literal["approve", "reject"]
    keys: list[str] = Field(min_length=1, max_length=2000)
    evidence_digest: str = Field(pattern=r"^[0-9a-f]{64}$")
    reason: str = Field(min_length=1, max_length=2000)


class ProposalDecisionResult(BaseModel):
    decision: Literal["approve", "reject"]
    corrected: int
    added: int
    rejected: int
    created_edition_ids: list[UUID]


# ---------------------------------------------------------------- reading the catalog


def _detect(conn, set_id: str | None):
    """(proposals with evidence, set names) for one set or every set, minus rejected keys. Reads one snapshot per query;
    a decision re-reads under the catalog lock."""
    rows = conn.execute("""SELECT e.id,e.printing_id,e.descriptor_key,e.descriptor,d.set_id,d.set_name,d.collector_number,
      d.display_name,CASE WHEN m.mapping_state='verified' THEN m.product_id END AS product_id
      FROM catalog_state s JOIN catalog_generation_edition ge ON ge.generation_id=s.active_generation AND ge.active
      JOIN catalog_edition e ON e.id=ge.edition_id JOIN catalog_printing_display d ON d.printing_id=e.printing_id
      LEFT JOIN catalog_edition_metadata m ON m.edition_id=e.id
      WHERE s.singleton AND (%(set)s::text IS NULL OR d.set_id=%(set)s)
        AND e.printing_id IN (SELECT vm.printing_id FROM catalog_edition_metadata vm
          WHERE vm.mapping_state='verified' AND vm.product_id IS NOT NULL)
      ORDER BY e.printing_id,e.id""", {"set": set_id}).fetchall()
    every = {}
    if rows:
        # Every Edition row, active or not: a proposal never makes collectors see a finish twice.
        for row in conn.execute("SELECT printing_id,descriptor_key,descriptor FROM catalog_edition WHERE printing_id=ANY(%s)",
                                (sorted({row["printing_id"] for row in rows}, key=str),)):
            every.setdefault(row["printing_id"], []).append(row)
    products = sorted({row["product_id"] for row in rows if row["product_id"] is not None})
    prices, info = {}, {}
    if products:
        for row in conn.execute("""SELECT product_id,sub_type_name,market_price FROM tcgplayer_price
          WHERE product_id=ANY(%s) ORDER BY product_id,sub_type_name""", (products,)):
            prices.setdefault(row["product_id"], []).append(row)
        info = {row["product_id"]: row for row in conn.execute(
            "SELECT product_id,group_id,name,number FROM tcgplayer_product WHERE product_id=ANY(%s)", (products,))}
    rejected = {proposal_key(row["printing_id"], row["product_id"], row["sub_type_name"]) for row in conn.execute(
        "SELECT printing_id,product_id,sub_type_name FROM edition_proposal_decision WHERE decision='rejected'")}
    printings = {}
    for row in rows:
        printings.setdefault(row["printing_id"], []).append(row)
    found, set_names = [], {}
    for printing_id, members in printings.items():
        editions = [Edition(row["id"], row["descriptor"], row["product_id"]) for row in members]
        offered = {product: frozenset(price["sub_type_name"] for price in prices.get(product, ()))
                   for product in {edition.product_id for edition in editions} - {None}}
        by_id = {row["id"]: row for row in members}
        for proposal in propose(printing_id, editions, offered, every.get(printing_id, [])):
            card, product = by_id[proposal.edition_id], info.get(proposal.product_id)
            if proposal.key in rejected or (proposal.kind == "correct_finish" and card["descriptor_key"] != json.dumps(
                    card["descriptor"], sort_keys=True)):
                # The import reads an owned Edition's identity back from its key (catalog.owner_claims), so only an
                # Edition whose key is its descriptor's JSON is corrected. Legacy keys stay with the metadata review.
                continue
            set_names[card["set_id"]] = card["set_name"]
            found.append(ProposalView(
                key=proposal.key, kind=proposal.kind, printing_id=printing_id, edition_id=proposal.edition_id,
                name=card["display_name"], set_id=card["set_id"], collector_number=card["collector_number"],
                descriptor=proposal.descriptor, sibling_descriptor=card["descriptor"], product_id=proposal.product_id,
                product_name=product["name"] if product else None, product_number=product["number"] if product else None,
                group_id=product["group_id"] if product else None, sub_type_name=proposal.sub_type_name,
                offered=[OfferedSubtype(sub_type_name=price["sub_type_name"],
                                        market_price=None if price["market_price"] is None else str(price["market_price"]))
                         for price in prices.get(proposal.product_id, ())]))
    return found, set_names


def _set_view(conn, set_id: str) -> ProposalSetView | None:
    found, names = _detect(conn, set_id)
    if not found:
        return None
    found.sort(key=lambda item: (_number_order(item.collector_number), item.name, item.key))
    # What a decision changes, not the market prices shown beside it, which every daily price import moves.
    bound = [{**item.model_dump(mode="json", include=DIGEST_FIELDS),
              "offered": [entry.sub_type_name for entry in item.offered]} for item in found]
    digest = hashlib.sha256(json.dumps(bound, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return ProposalSetView(set_id=set_id, set_name=names[set_id], proposals=found, evidence_digest=digest)


def _number_order(number: str):
    digits = "".join(char for char in number if char.isdigit())
    return (int(digits) if digits else 10**9, number)


@router.get("/api/admin/edition-proposals", response_model=list[ProposalSetSummary])
def proposal_sets(user_id: str = Depends(verified_user)):
    with connect() as conn:
        require_owner(conn, user_id)
        found, names = _detect(conn, None)
    counts = {}
    for item in found:
        corrections, additions = counts.get(item.set_id, (0, 0))
        counts[item.set_id] = (corrections + (item.kind == "correct_finish"), additions + (item.kind == "add_edition"))
    return [ProposalSetSummary(set_id=set_id, set_name=names[set_id], corrections=corrections, additions=additions)
            for set_id, (corrections, additions) in sorted(counts.items(), key=lambda pair: (names[pair[0]], pair[0]))]


@router.get("/api/admin/edition-proposals/sets/{set_id}", response_model=ProposalSetView)
def proposal_set(set_id: str, user_id: str = Depends(verified_user)):
    with connect() as conn:
        require_owner(conn, user_id)
        view = _set_view(conn, set_id)
    if view is None:
        fail(404, "NO_PROPOSALS")
    return view


# ---------------------------------------------------------------- the owner's decision


def _evidence(item: ProposalView) -> dict:
    return {key: value for key, value in item.model_dump(mode="json").items() if key not in ("key", "kind", "printing_id")}


def _product_url(product_id: int) -> str:
    return f"https://www.tcgplayer.com/product/{product_id}"


def _add_edition(conn, generation, item: ProposalView, reason: str, user_id: str):
    """Create the proposed Edition as an owner-approved missing-card Edition and map it to the product. Returns its id."""
    descriptor_key = json.dumps(item.descriptor, sort_keys=True)
    if conn.execute("SELECT 1 FROM catalog_edition WHERE printing_id=%s AND descriptor_key=%s",
                    (item.printing_id, descriptor_key)).fetchone():
        fail(409, "PROPOSALS_CHANGED")
    evidence_url = _product_url(item.product_id)
    report_id = conn.execute("""INSERT INTO missing_card_report(reporter_id,kind,status,printing_id,descriptor,evidence_url,note,
      review_reason,reviewer_id,reviewed_at) VALUES (NULL,'edition','approved',%s,%s,%s,%s,%s,%s,now()) RETURNING id""",
                             (item.printing_id, json.dumps(item.descriptor), evidence_url,
                              f"TCGplayer prices product {item.product_id} as {item.sub_type_name}.", reason,
                              user_id)).fetchone()["id"]
    edition_id = conn.execute("INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor) VALUES (%s,%s,%s) RETURNING id",
                              (item.printing_id, descriptor_key, json.dumps(item.descriptor))).fetchone()["id"]
    conn.execute("INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id) VALUES (%s,%s,%s)",
                 (generation, edition_id, item.printing_id))
    revision = conn.execute("UPDATE catalog_state SET revision=revision+1 WHERE singleton RETURNING revision").fetchone()["revision"]
    conn.execute("""INSERT INTO catalog_override(report_id,printing_id,edition_id,revision,reviewer_id,evidence_url,reason,action)
      VALUES (%s,%s,%s,%s,%s,%s,%s,'approve_edition')""",
                 (report_id, item.printing_id, edition_id, revision, user_id, evidence_url, reason))
    conn.execute("UPDATE missing_card_report SET approved_edition_id=%s WHERE id=%s", (edition_id, report_id))
    # The maintainer mapping the metadata review's "correct" decision writes. Only an owner action changes it: the
    # import never re-evaluates an owner-approved Edition (catalog_targets.refresh_editions).
    clock = conn.execute("SELECT catalog_begin_correction() AS revision").fetchone()["revision"]
    reviewed = {"product_id": item.product_id, "quote_variant": None}
    decision_id = conn.execute("""INSERT INTO catalog_metadata_decision(target,printing_id,edition_id,decision,reviewed_value,
      checks,basis_revision,evidence_url,reason,reviewer_id,clock_revision)
      SELECT 'marketplace',%s,%s,'correct',%s,%s,m.public_revision,%s,%s,%s,%s FROM catalog_edition_metadata m
      WHERE m.edition_id=%s RETURNING id""",
                               (item.printing_id, edition_id, json.dumps(reviewed),
                                json.dumps({"printing": "passed", "product": "passed", "variant": "not_established"}),
                                evidence_url, reason, user_id, clock, edition_id)).fetchone()["id"]
    conn.execute("""UPDATE catalog_edition_metadata SET mapping_state='verified',mapping_reason=NULL,product_id=%s,quote_variant=NULL,
      mapping_basis='maintainer',mapping_decision_id=%s,matching_activation_id=NULL,accepted_fingerprint=NULL,
      accepted_projection=NULL,auto_closed=true,mapping_revision=mapping_revision+1,updated_at=now() WHERE edition_id=%s""",
                 (item.product_id, decision_id, edition_id))
    return edition_id, report_id


def _shown_already(conn, item: ProposalView) -> bool:
    """Whether another Edition row of the Printing, active or not, already shows the finish the proposal would show.
    Earlier proposals of the same decision count, so one decision never gives a Printing a finish twice."""
    others = conn.execute("SELECT descriptor FROM catalog_edition WHERE printing_id=%s AND id IS DISTINCT FROM %s",
                          (item.printing_id, item.edition_id if item.kind == "correct_finish" else None))
    return any(facets(row["descriptor"]) == facets(item.descriptor) for row in others)


def _correct_finish(conn, item: ProposalView):
    """Rewrite the Edition's descriptor to the corrected finish (ADR 0027) and republish its public record. Its id,
    identity, public reference, holdings and mapping stay as they are. The catalog revision moves, as for an addition,
    so an open Catalog page reloads the finish."""
    conn.execute("UPDATE catalog_edition SET descriptor=%s WHERE id=%s", (json.dumps(item.descriptor), item.edition_id))
    conn.execute("UPDATE catalog_state SET revision=revision+1 WHERE singleton")
    # A new public revision; the enqueue trigger on catalog_edition_metadata delivers the record at it.
    conn.execute("UPDATE catalog_edition_metadata SET public_revision=catalog_begin_correction() WHERE edition_id=%s",
                 (item.edition_id,))


@router.post("/api/admin/edition-proposals/sets/{set_id}/decision", response_model=ProposalDecisionResult)
def decide(set_id: str, command: ProposalDecisionInput, user_id: str = Depends(verified_user)):
    reason = " ".join(command.reason.split())
    if not reason:
        fail(422, "REASON_REQUIRED")
    keys = list(dict.fromkeys(command.keys))
    created, printings = [], set()
    counts = {"corrected": 0, "added": 0, "rejected": 0}
    try:
        with connect() as conn, conn.transaction():
            require_owner(conn, user_id)
            conn.execute(f"SET LOCAL lock_timeout='{LOCK_TIMEOUT}'")
            # Lock order of the import and of missing-card approval: the catalog state, then the commit-ordered clock.
            state = conn.execute("SELECT active_generation FROM catalog_state WHERE singleton FOR UPDATE").fetchone()
            if not state or not state["active_generation"]:
                fail(409, "CATALOG_UNAVAILABLE")
            conn.execute("SELECT catalog_begin_correction()")
            view = _set_view(conn, set_id)
            if view is None or not hmac.compare_digest(command.evidence_digest, view.evidence_digest):
                fail(409, "PROPOSALS_CHANGED")
            shown = {item.key: item for item in view.proposals}
            if any(key not in shown for key in keys):
                fail(422, "UNKNOWN_PROPOSAL")
            for key in keys:
                item = shown[key]
                approved = command.decision == "approve"
                if approved and _shown_already(conn, item):
                    fail(409, "PROPOSALS_CHANGED")
                edition_id, report_id = item.edition_id if item.kind == "correct_finish" else None, None
                if approved and item.kind == "correct_finish":
                    _correct_finish(conn, item)
                if approved and item.kind == "add_edition":
                    edition_id, report_id = _add_edition(conn, state["active_generation"], item, reason, user_id)
                    created.append(edition_id)
                conn.execute("""INSERT INTO edition_proposal_decision(kind,decision,printing_id,product_id,sub_type_name,edition_id,
                  descriptor,report_id,evidence,reason,reviewer_id) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                             (item.kind, "approved" if approved else "rejected", item.printing_id, item.product_id,
                              item.sub_type_name, edition_id, json.dumps(item.descriptor), report_id,
                              json.dumps(_evidence(item)), reason, user_id))
                printings.add(item.printing_id)
                counts["rejected" if not approved else "corrected" if item.kind == "correct_finish" else "added"] += 1
    except psycopg.errors.LockNotAvailable:
        fail(409, "CATALOG_BUSY")
    except psycopg.errors.UniqueViolation:
        fail(409, "PROPOSALS_CHANGED")
    if command.decision == "approve":
        # Committed: the public catalog records and the price binding follow, best effort and recoverable.
        publish_catalog_best_effort(printing_ids=sorted(printings, key=str))
        spawn_rebind()
    return ProposalDecisionResult(decision=command.decision, created_edition_ids=created, **counts)
