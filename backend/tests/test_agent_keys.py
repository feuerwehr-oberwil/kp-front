"""Agent keys (app/auth/agent_keys): what one may do, what stays closed, and that it can be revoked."""

import pytest
from httpx import ASGITransport, AsyncClient

from app.auth.agent_keys import _CHANGE, ALLOWED
from app.main import app

pytestmark = pytest.mark.asyncio


@pytest.fixture
async def agent(client, admin_login):
    """``await agent("change")`` → a client of its own, signed in with a new key."""
    await admin_login(client)
    opened: list[AsyncClient] = []

    async def _open(scope: str) -> tuple[AsyncClient, str]:
        r = await client.post("/api/admin/agent-keys", json={"name": "Station Musterdorf", "scope": scope})
        assert r.status_code == 201, r.text
        other = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
        opened.append(other)
        signed_in = await other.post("/api/admin/login", json={"secret": r.json()["key"]})
        assert signed_in.json() == {"ok": True, "agent": "Station Musterdorf", "scope": scope}
        return other, r.json()["id"]

    yield _open
    for other in opened:
        await other.aclose()


async def _write(client) -> int:
    version = (await client.get("/api/config")).json()["version"]
    r = await client.put("/api/config", json={"identity": {"appName": "Neu"}}, headers={"If-Match": version})
    return r.status_code


async def test_a_read_key_reads_and_changes_nothing(agent):
    other, _ = await agent("read")
    assert (await other.get("/api/system")).status_code == 200
    assert "alarmKeywords" in (await other.get("/api/config")).json()  # the whole document, for the folder
    assert await _write(other) == 403
    for method, path in _CHANGE:
        url = path.replace("{object_id}", "00000000-0000-0000-0000-000000000000").replace("{", "").replace("}", "")
        r = await other.request(method, url.replace("entry_id", "1"), json={})
        assert r.status_code == 403, (method, path, r.status_code)


async def test_a_change_key_changes_and_the_history_names_it(agent, client):
    other, _ = await agent("change")
    assert await _write(other) == 200
    assert await _write(client) == 200  # a person, right after: no name of a tool on it
    r = await other.put("/api/integrations/credentials/stt_api_key", json={"value": "geheim-123"})
    assert r.status_code == 200
    assert "geheim-123" not in (await other.get("/api/integrations/credentials")).text
    [person] = (await client.get("/api/config/history")).json()
    assert person["agent"] is None
    assert await _write(other) == 200
    assert (await client.get("/api/config/history")).json()[0]["agent"] == "Station Musterdorf"
    assert (await client.get("/api/integrations/credentials-audit")).json()[0]["by"] == "Station Musterdorf"


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("GET", "/api/auth/users"),
        ("POST", "/api/auth/users"),
        ("GET", "/api/personnel"),
        ("GET", "/api/incidents"),
        ("DELETE", "/api/incidents/00000000-0000-0000-0000-000000000000"),
        ("GET", "/api/capture/secret"),
        ("POST", "/api/incident-link/secret/rotate"),
        ("GET", "/api/stats/secret"),
        ("GET", "/api/station-workbook/export"),
        ("GET", "/api/admin/agent-keys"),
        ("POST", "/api/admin/agent-keys"),
        ("PUT", "/api/integrations/credentials/entra_login_accounts"),
    ],
)
async def test_logins_people_einsaetze_and_handed_out_keys_stay_closed(agent, method, url):
    other, _ = await agent("change")
    assert (await other.request(method, url, json={"value": "x"})).status_code == 403


async def test_revoking_ends_the_open_session(agent, client):
    other, key_id = await agent("change")
    assert (await client.delete(f"/api/admin/agent-keys/{key_id}")).status_code == 204
    assert (await other.get("/api/system")).status_code == 401
    assert (await client.get("/api/admin/agent-keys")).json() == []


async def test_a_wrong_key_is_a_wrong_secret(client):
    assert (await client.post("/api/admin/login", json={"secret": "kpa_falsch"})).status_code == 401


async def test_every_allowed_route_exists():
    """A renamed route would leave a dead entry here and close it to agents without a word."""

    def paths(routes) -> set[tuple[str, str]]:
        spec = app.openapi()["paths"]
        return {(m.upper(), p) for p, ops in spec.items() for m in ops}

    known = paths(app.routes) | {("GET", "/ready"), ("GET", "/api/branding/file/{key:path}")}
    assert ALLOWED["change"] - known == set()
