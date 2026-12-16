import time
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from rizhiyi_mcp.config import RuntimeConfig
from rizhiyi_mcp.gateway import create_http_app
from rizhiyi_mcp.jwt_session import LogEaseJWT, LogEaseJWTSession, LogEaseLoginError
from rizhiyi_mcp.oauth_client import OAuthClient, OAuthClientError, OAuthIntrospectResult
from tests.support import STREAMABLE_JSON_ACCEPT

PRM = "/.well-known/oauth-protected-resource"
PATH = "/mcp/log-tools"
ISSUER = "https://id.example"


def config(**options):
    return RuntimeConfig(
        _env_file=None, oauth_enable=True, oauth_issuer=ISSUER, oauth_skip_exchange=True, **options
    )


def rpc(client, auth=None, session=None):
    headers = {"accept": STREAMABLE_JSON_ACCEPT}
    if auth:
        headers["authorization"] = auth
    if session:
        headers["mcp-session-id"] = session
    return client.post(
        PATH,
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/list" if session else "initialize",
            "params": {},
        },
    )


def test_discovery_proxy():
    public = "https://mcp.example/proxy"
    settings = config(
        mcp_public_base_url=public,
        oauth_authorization_servers=["https://as.example"],
        oauth_scopes_supported=["openid", "read"],
    )
    with TestClient(create_http_app(settings)) as client:
        response = rpc(client)
        assert response.status_code == 401
        assert (
            response.headers["www-authenticate"]
            == f'Bearer resource_metadata="{public}{PRM}{PATH}", scope="openid read"'
        )
        assert client.get(PRM + PATH).json() == {
            "resource": public + PATH,
            "authorization_servers": ["https://as.example"],
            "scopes_supported": ["openid", "read"],
            "bearer_methods_supported": ["header"],
        }
        assert client.get(PRM).json() == client.get("/mcp" + PRM).json()
        assert client.get(PRM + "/mcp/unknown").status_code == 404
        assert client.get("/healthz").json()["oauth_discovery_enabled"]


def test_disabled():
    with TestClient(create_http_app(RuntimeConfig(_env_file=None, oauth_enable=False))) as client:
        assert client.get(PRM).status_code == 404
        assert "www-authenticate" not in rpc(client).headers
        assert rpc(client, "Bearer example").status_code == 400


@pytest.mark.parametrize("auth", ["Basic dXNlcjpwYXNz", "apikey user:key"])
def test_existing_auth(auth):
    with TestClient(create_http_app(config())) as client:
        assert rpc(client, auth).status_code == 200


def test_bearer_lifecycle(monkeypatch, caplog):
    now = int(time.time())
    intro = OAuthIntrospectResult(active=True, exp=now + 600)
    inspect = AsyncMock(
        side_effect=[
            OAuthIntrospectResult(active=False, raw={"message": "sensitive-value"}),
            intro,
            OAuthIntrospectResult(active=True, exp=now + 600),
        ]
    )
    login = AsyncMock(return_value=LogEaseJWT("local", "refresh", "Bearer", now + 900, {}))
    monkeypatch.setattr(OAuthClient, "introspect", inspect)
    monkeypatch.setattr(LogEaseJWTSession, "_call_logease_login", login)
    with TestClient(create_http_app(config())) as client:
        assert client.get(PRM + PATH).json()["authorization_servers"] == [ISSUER]
        denied = rpc(client, "Bearer sensitive-value")
        assert denied.status_code == 401 and "www-authenticate" in denied.headers
        assert "sensitive-value" not in denied.text + caplog.text
        login.assert_not_called()
        auth = "Bearer valid"
        session = rpc(client, auth).headers["mcp-session-id"]
        assert "tools" in rpc(client, auth, session).json()["result"]
        assert login.await_count == 1
        assert rpc(client, "Bearer changed", session).json()["error"] == "SESSION_AUTH_MISMATCH"
        intro.exp = now - 1
        expired = rpc(client, auth, session)
        assert expired.status_code == 401 and "www-authenticate" in expired.headers
        assert expired.json()["error"] == "OAUTH_TOKEN_EXPIRED"
        assert rpc(client, "Bearer renewed").headers["mcp-session-id"] != session


def test_idp_failure(monkeypatch, caplog):
    error = OAuthClientError(
        "secret-value",
        code="OAUTH_INTROSPECT_FAILED",
        retryable=True,
        status=503,
        details={"body": "secret-value"},
    )
    monkeypatch.setattr(OAuthClient, "introspect", AsyncMock(side_effect=error))
    with TestClient(create_http_app(config())) as client:
        response = rpc(client, "Bearer example")
        assert response.status_code == 502
        assert "secret-value" not in response.text + caplog.text
        assert "www-authenticate" not in response.headers


@pytest.mark.asyncio
async def test_refresh_fallback(monkeypatch):
    now = int(time.time())
    settings = config()
    client = OAuthClient(settings)
    session = LogEaseJWTSession(
        raw_bearer_token="example", runtime_config=settings, oauth_client=client
    )
    monkeypatch.setattr(
        client, "introspect", AsyncMock(return_value=OAuthIntrospectResult(True, exp=now + 600))
    )
    monkeypatch.setattr(
        session,
        "_call_logease_login",
        AsyncMock(
            side_effect=[
                LogEaseJWT("first", "refresh", "Bearer", now + 30, {}),
                LogEaseJWT("second", None, "Bearer", now + 300, {}),
            ]
        ),
    )
    refresh = AsyncMock(side_effect=LogEaseLoginError("failed"))
    monkeypatch.setattr(session, "_refresh_logease_jwt", refresh)
    assert (await session.get_logease_auth_headers())["Authorization"] == "Bearer first"
    assert (await session.get_logease_auth_headers())["Authorization"] == "Bearer second"
    refresh.assert_awaited_once()
