"""What a Riftbound Deck's public snapshot holds (#1085): exactly the fields the publishing spec lists, and no more.

``PublicSnapshot`` writes it. It refuses any other field, so nothing private reaches the public file by accident.
``StoredSnapshot`` reads it back. It ignores a field it doesn't know, so after a rollback a Deck that a newer release
published can still be listed or made Unlisted. It never returns that field.
"""
from datetime import datetime
from typing import Literal

from pydantic import ConfigDict, Field

from app.core.publications.publish import PublicModel

PUBLIC_REF = r'^[0-9a-f]{48}$'


class PublicCard(PublicModel):
    name: str
    set_name: str
    set_code: str
    collector_number: str
    finish: str  # 'unspecified' when the source names none
    card_types: list[str]
    domains: list[str]
    quantity: str
    position: int  # its place in the Deck List, from 0
    edition_ref: str = Field(pattern=PUBLIC_REF)
    printing_ref: str = Field(pattern=PUBLIC_REF)


class PublicSnapshot(PublicModel):
    game: Literal['riftbound']  # so neither game can read the other's file by mistake
    title: str
    version: int
    published_at: datetime
    target_format: Literal['standard']
    total: str
    cards: list[PublicCard]


class StoredCard(PublicCard):
    model_config = ConfigDict(extra='ignore')


class StoredSnapshot(PublicSnapshot):
    model_config = ConfigDict(extra='ignore')
    cards: list[StoredCard]
