"""Riftbound's card pictures (#935, ADR 0020 amendment): GET /api/art/{printing_id}/{size}, which the gateway serves at
/api/riftbound/art/... to signed-in collectors.

A picture is linked, never fetched or stored here. The route answers a redirect to TCGplayer's own file, at an address built
from the Printing's TCGplayer product id and nothing else, so it cannot send a browser anywhere else. The
``catalog_printing_art`` view (migrations/riftbound/006_card_pictures.sql) decides which Printings have a picture and holds
the off switch; the id is checked again here because this is where it becomes an address.
"""
import re
from uuid import UUID

from fastapi import APIRouter, Depends, Path
from fastapi.responses import JSONResponse, RedirectResponse, Response

from app.games.riftbound.db import connect
from app.games.riftbound.identity import verified_user

PRODUCT_ID = re.compile(r"[1-9][0-9]{0,8}")
WIDTHS = {"small": 200, "large": 400}
# A Printing's product id never changes, so a day of reuse saves a gallery's repeat requests. It is no longer than that
# because a browser keeps following a cached redirect after the pictures are turned off.
CACHE = "private, max-age=86400"

SOURCE_ID = """SELECT p.source_id FROM catalog_printing p JOIN catalog_printing_art a ON a.printing_id = p.id
  WHERE p.id = %s AND a.small_art_url IS NOT NULL"""

router = APIRouter(prefix="/api/art", dependencies=[Depends(verified_user)])


def picture_address(source_id: str | None, size: str) -> str | None:
    """TCGplayer's address for a product's picture, or None when the id is not a product id or the size is unknown."""
    if size not in WIDTHS or not source_id or not PRODUCT_ID.fullmatch(source_id):
        return None
    return f"https://tcgplayer-cdn.tcgplayer.com/product/{source_id}_{WIDTHS[size]}w.jpg"


def source_id(printing_id: str) -> str | None:
    try:
        found = UUID(printing_id)
    except ValueError:
        return None
    with connect() as conn:
        row = conn.execute(SOURCE_ID, (found,)).fetchone()
    return row["source_id"] if row else None


@router.get("/{printing_id}/{size}", response_class=Response, status_code=302,
            responses={302: {"description": "The linked picture"}, 404: {"description": "No picture"}})
def art(printing_id: str = Path(max_length=64), size: str = Path(max_length=16)):
    address = picture_address(source_id(printing_id), size)
    if address is None:
        return JSONResponse({"detail": {"code": "ART_NOT_FOUND", "message": "Card art is not available."}},
                            status_code=404, headers={"Cache-Control": "no-store"})
    return RedirectResponse(address, status_code=302, headers={"Cache-Control": CACHE})
