"""Who is calling the Riftbound backend: the gateway's signed identity, verified with Riftbound's own key.

Same header and HMAC transport as ``app.identity.verified_user`` (the gateway signs method, path, body hash, user and
time), but the secret is ``RIFTBOUND_INTERNAL_AUTH_SECRET``. ADR 0023 gives Riftbound its own key, so a request signed
with Pokémon's ``INTERNAL_AUTH_SECRET`` is rejected here. No key is created or configured by this code.

This repeats ``verified_user``'s check rather than sharing it, because the slice leaves ``app.identity`` untouched.
Consolidating the signature check into one core helper is a later candidate.
"""
import hashlib
import hmac
import os
import time

from fastapi import Header, HTTPException, Request

SECRET_ENV = "RIFTBOUND_INTERNAL_AUTH_SECRET"
MIN_KEY_LENGTH = 32
MAX_SKEW_SECONDS = 30
MAX_TIME_DIGITS = 12  # a Unix time is ten digits; anything longer is not a time the gateway signed
HEX = frozenset("0123456789abcdef")


def require_key() -> None:
    """Refuses to start without a key of at least 32 characters, naming the setting but never its value (#786).

    It cannot check that the key differs from Pokémon's, because this process never receives Pokémon's key; the gateway,
    which holds both, checks that."""
    if len(os.environ.get(SECRET_ENV, "")) < MIN_KEY_LENGTH:
        raise RuntimeError(f"{SECRET_ENV} must be at least {MIN_KEY_LENGTH} characters")


async def verified_user(
    request: Request,
    x_internal_user: str | None = Header(default=None),
    x_internal_time: str | None = Header(default=None),
    x_internal_signature: str | None = Header(default=None),
) -> str:
    """The user id the gateway signed for this request, or 401."""
    secret = os.environ.get(SECRET_ENV, "")
    if not secret or not all((x_internal_user, x_internal_time, x_internal_signature)):
        raise HTTPException(401, "Authentication required")
    # Malformed input is rejected before any arithmetic or comparison, so no header can raise past the 401.
    if not (x_internal_time.isascii() and x_internal_time.isdigit() and len(x_internal_time) <= MAX_TIME_DIGITS):
        raise HTTPException(401, "Authentication required")
    if len(x_internal_signature) != 64 or not set(x_internal_signature) <= HEX:
        raise HTTPException(401, "Authentication required")
    stamp = int(x_internal_time)
    if abs(time.time() - stamp) > MAX_SKEW_SECONDS:
        raise HTTPException(401, "Authentication required")
    body_hash = hashlib.sha256(await request.body()).hexdigest()
    message = f"{request.method}\n{request.url.path}\n{body_hash}\n{x_internal_user}\n{stamp}".encode()
    expected = hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, x_internal_signature):
        raise HTTPException(401, "Authentication required")
    return x_internal_user
