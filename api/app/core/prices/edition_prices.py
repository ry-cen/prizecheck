"""``POST /api/prices/editions`` as every game answers it: the request, its limits and the answer; game-free.

A game's route checks its own caller, sets its own time limit and passes in how it reads its prices.

Contract: docs/prices.md.
"""
from collections.abc import Callable
from uuid import UUID

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.prices.price_budget import MAX_BODY_BYTES
from app.core.prices.quotes import QuoteView

MAX_EDITIONS = 64


class PriceRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    edition_ids: list[UUID] = Field(min_length=1, max_length=MAX_EDITIONS)


class PriceRow(QuoteView):
    edition_id: UUID


class PricesResponse(BaseModel):
    prices: list[PriceRow]
    withheld: bool


async def bounded_body(request: Request) -> bytes:
    """413 by byte length, ahead of JSON and schema validation."""
    declared = request.headers.get('content-length')
    if declared and declared.isdigit() and int(declared) > MAX_BODY_BYTES:
        raise HTTPException(413, {'code': 'PAYLOAD_TOO_LARGE'})
    body = await request.body()
    if len(body) > MAX_BODY_BYTES:
        raise HTTPException(413, {'code': 'PAYLOAD_TOO_LARGE'})
    return body


def edition_prices_answer(body: bytes, quotes: Callable[[list[UUID]], dict[UUID, QuoteView]]) -> JSONResponse:
    """The answer to ``body``, or 422. ``quotes`` gives the game's price view of each Edition asked for, in request order."""
    try:
        command = PriceRequest.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, {'code': 'INVALID_REQUEST'}) from None
    views = quotes(command.edition_ids)
    rows = [PriceRow(edition_id=edition_id, **view.model_dump()) for edition_id, view in views.items()]
    withheld = any(view.reason in ('deadline', 'validation_unavailable') for view in views.values())
    return JSONResponse(PricesResponse(prices=rows, withheld=withheld).model_dump(mode='json'),
                        headers={'cache-control': 'no-store'})
