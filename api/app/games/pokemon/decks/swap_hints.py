"""Pokémon's half of the Want List's Swap hint (decklist import #211): which Card Editions share a Reprint Group
(``catalog_reprint_group_member``, ``app.games.pokemon.catalog.reprint_groups``), read for the lines that still need
copies. What a hint offers, and the collector's Will accept choices, are ``app.core.decks.swap_hints``.

Every Basic Energy Printing is in no Reprint Group, so it gets no hint ("No group, no hint" there). The import's Basic
Energy grouping (spec "Allocation and Edition choice") does not apply here."""
from collections.abc import Iterable
from uuid import UUID

from app.core.connection_reuse import keep_plan, kept
from app.core.decks.copy_allocation import allocate
from app.core.decks.swap_hints import IN_PLAY, GroupEdition, SwapCapture, capture_swaps, has_rules
from app.core.inventory.allocation import WantListCounting

# The effective groups of the given Editions' Printings.
GROUPS = """SELECT DISTINCT g.group_id FROM catalog_edition e
  JOIN catalog_reprint_group_member g ON g.printing_id=e.printing_id
  WHERE e.id=ANY(%s)"""

# The Editions in play of the given groups, with what the hint shows and the page's card order needs, and whether each may
# start a new Deck List line (deck_list_printing.AVAILABLE_EDITIONS's rule).
MEMBERS = """SELECT e.id AS edition_id,g.group_id,coalesce(pd.display_name,ci.display_name) AS name,
  coalesce(pd.set_id,'') AS set_id,psc.set_code AS set_code,coalesce(pd.set_name,'') AS set_name,
  coalesce(pd.collector_number,'') AS collector_number,e.descriptor,
  EXISTS (SELECT 1 FROM catalog_state s
    JOIN catalog_generation_edition ge ON ge.generation_id=s.active_generation AND ge.edition_id=e.id AND ge.active
    JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
    WHERE s.singleton AND NOT gp.tombstoned) AS available
  FROM catalog_reprint_group_member g
  JOIN catalog_printing p ON p.id=g.printing_id
  JOIN catalog_identity ci ON ci.id=p.identity_id
  JOIN catalog_printing_set_code psc ON psc.printing_id=p.id
  JOIN catalog_edition e ON e.printing_id=p.id
  LEFT JOIN catalog_printing_display pd ON pd.printing_id=p.id
  WHERE g.group_id=ANY(%s) AND """ + IN_PLAY
MEMBERS_KEPT = kept(MEMBERS)


def group_editions(conn, user_id: str, needed: Iterable[UUID]) -> list[GroupEdition]:
    """The Editions in play (``swap_hints.IN_PLAY``) of the Reprint Groups the ``needed`` Editions' Printings are in. An
    Edition whose Printing is in no group brings none, not even itself."""
    wanted = sorted(set(needed))
    groups = [row['group_id'] for row in conn.execute(GROUPS, (wanted,))] if wanted else []
    if not groups:
        return []
    keep = keep_plan(groups)
    return [GroupEdition(**row) for row in conn.execute(MEMBERS_KEPT if keep else MEMBERS, (groups, user_id, user_id),
                                                        prepare=keep)]


def read_swaps(conn, user_id: str, deck_id: UUID | None, needed: set[UUID], counting: WantListCounting) -> SwapCapture:
    """What the Swap hints of the lines in scope need (#211), read in the capture's transaction."""
    if deck_id is not None and has_rules(conn, user_id):
        # Will accept isn't closed under Reprint Groups (#275): hand the hints out over every Deck's needed lines, as
        # the All Decks read does, so this Deck is offered exactly what that read offers it.
        every = {row['edition_id'] for row in conn.execute(
            'SELECT edition_id FROM deck_list_line WHERE owner_id=%s', (user_id,))}
        needed = {edition for (_, edition), line in allocate(conn, user_id, every, counting).lines.items()
                  if line.need > 0}
    return capture_swaps(conn, user_id, needed, counting, group_editions=group_editions(conn, user_id, needed))
