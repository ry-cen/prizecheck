"""Riftbound's Collection Import rules, which the shared routes (app.core.imports.collection_import_routes) read through
Riftbound's runtime: a file read by its header or a pasted card list (collection_reader), matched against the Riftbound
Catalog (collection_matcher). No tracker's export is read by name, and nothing is left out by a filter."""
from app.core.imports.collection_draft import CollectionImportRules

from . import collection_matcher as matcher
from . import collection_reader as reader

RIFTBOUND_IMPORT = CollectionImportRules(
    read=reader.read,
    read_paste=reader.read_paste,
    unreadable="PrizeCheck can't read this file. It reads CSV files with a header row and columns for each card's "
               "name, or its set and number.",
    match=matcher.match,
    left_out_reasons=(),
    edition_for=matcher.edition_for,
    public_descriptor=matcher.public_descriptor,
    wanted_finish=matcher.finish_of,
    choose=matcher.choose,
    unspecified=matcher.unspecified,
)
