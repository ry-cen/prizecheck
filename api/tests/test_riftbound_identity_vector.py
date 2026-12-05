"""The fixed identity vector in riftbound_contract/identity-vector.json, checked against the Riftbound verifier.

auth/tests/riftbound-gateway.test.ts signs the same request with the gateway's own signer, so the gateway and the backend
agree on the message, the key and the path rule: the signed path is the one the backend reads, percent-decoded. The
vector holds no `%25`, which TestClient would decode twice where uvicorn decodes once.
"""
import hashlib
import hmac
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.games.riftbound import identity

VECTOR = json.loads((Path(__file__).parent / 'riftbound_contract' / 'identity-vector.json').read_text())
app = FastAPI()


@app.api_route('/{rest:path}', methods=['GET', 'POST'])
def signed_user(user: str = Depends(identity.verified_user)):
    return {'user': user}


def send(signature, monkeypatch):
    monkeypatch.setenv(identity.SECRET_ENV, VECTOR['key'])
    monkeypatch.setattr(identity, 'time', SimpleNamespace(time=lambda: int(VECTOR['stamp'])))
    headers = {'x-internal-user': VECTOR['user'], 'x-internal-time': VECTOR['stamp'], 'x-internal-signature': signature}
    return TestClient(app).request(VECTOR['method'], VECTOR['backend_target'], content=VECTOR['body'].encode(),
                                   headers=headers)


def test_the_verifier_accepts_the_vector_signed_over_the_decoded_path(monkeypatch):
    response = send(VECTOR['signature'], monkeypatch)
    assert response.status_code == 200
    assert response.json() == {'user': VECTOR['user']}


def test_the_verifier_refuses_the_vector_signed_over_the_path_as_sent(monkeypatch):
    as_sent = VECTOR['backend_target'].split('?')[0]
    assert as_sent != VECTOR['signed_path']
    body_hash = hashlib.sha256(VECTOR['body'].encode()).hexdigest()
    message = f"{VECTOR['method']}\n{as_sent}\n{body_hash}\n{VECTOR['user']}\n{VECTOR['stamp']}".encode()
    signature = hmac.new(VECTOR['key'].encode(), message, hashlib.sha256).hexdigest()
    response = send(signature, monkeypatch)
    assert response.status_code == 401
    assert response.json() == {'detail': 'Authentication required'}
