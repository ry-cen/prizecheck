"""Pokémon's public store of Published Decks: the folder or relay its own settings name."""
import os

from app.core.publications.public_projection import FilePublicProjection, HttpPublicProjection, ProjectionUnavailable


def public_projection_store():
    """Only adapter selection seam; callers retain identical projection semantics."""
    adapter = os.environ.get('PUBLIC_PROJECTION_ADAPTER', 'filesystem')
    if adapter == 'filesystem':
        return FilePublicProjection(os.environ.get('PUBLIC_PROJECTION_DIR', '.local/public-projections'))
    if adapter == 'http':
        return HttpPublicProjection(os.environ.get('PUBLIC_PROJECTION_URL', ''), os.environ.get('PUBLIC_PROJECTION_TOKEN', ''))
    raise ProjectionUnavailable()
