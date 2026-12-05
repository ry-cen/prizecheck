"""Pokémon's Collection Import rules (#226 to #234; spec "Collection import from other trackers", ADR 0014), which the
shared routes (app.core.imports.collection_import_routes) read through Pokémon's runtime.

- Files and pastes read by collection_import_reader: CSV, TSV or TXT exports from the TCGplayer app, Collectr,
  PriceCharting, TCG Collector, Dragon Shield and Sorted, files with name-like columns, and pasted lists.
- Rows match by collection_import_matcher, whose filters first leave out the rows PrizeCheck can't hold (watchlist rows,
  sealed product, other games and non-English cards, #231); a Basic Energy's other Printings are its candidates.
- Finishes by collection_import_finish, whose descriptors keep their physical keys only, so TCGdex's marketplace
  lookup IDs stay out of every response.
"""
from app.core.imports.collection_draft import CollectionImportRules

from . import collection_import_finish as finishes
from . import collection_import_matcher as matcher
from . import collection_import_reader as reader

POKEMON_IMPORT = CollectionImportRules(
    read=reader.read,
    read_paste=reader.read_paste,
    # The list of trackers whose exports are read (the web shows its own copy and opens its export steps instead).
    unreadable="PrizeCheck can't read this file. It reads CSV exports from the TCGplayer app, Collectr, PriceCharting, "
               "TCG Collector, Dragon Shield and Sorted, and CSV files with columns for each card's set and its number "
               "or name.",
    match=matcher.match,
    left_out_reasons=matcher.LEFT_OUT_REASONS,
    edition_for=matcher.edition_for,
    public_descriptor=finishes.public_descriptor,
    wanted_finish=finishes.wanted_from_descriptor,
    choose=finishes.choose,
    unspecified=matcher.is_unspecified,
)
