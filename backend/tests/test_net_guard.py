"""tests/net_guard.py: an outbound call a test forgot to stub fails at once, and reaches nobody."""

import socket

import httpx
import pytest
from net_guard import is_local


@pytest.mark.parametrize("host", [None, "", "localhost", b"localhost", "127.0.0.1", "::1", "0.0.0.0"])  # noqa: S104
def test_this_machine_resolves(host):
    assert is_local(host)


@pytest.mark.parametrize("host", ["api3.geo.admin.ch", b"overpass-api.de", "192.0.2.1", "localhost.example.com"])
def test_everything_else_does_not(host):
    assert not is_local(host)
    with pytest.raises(socket.gaierror, match="no host outside this machine"):
        socket.getaddrinfo(host, 443)


async def test_the_app_s_http_client_sees_an_unreachable_service():
    async with httpx.AsyncClient() as client:
        with pytest.raises(httpx.ConnectError):
            await client.get("https://api3.geo.admin.ch/")
