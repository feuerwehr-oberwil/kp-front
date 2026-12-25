"""The suite reaches no host outside this machine.

A test that forgets to stub an outbound call used to make it: 63 tests asked geo.admin.ch for the
incident's address, and two waited for the public Overpass mirrors – 5 s here, up to 47 s on a
GitHub runner, where a mirror holds the line until the time-out. The app treats an unreachable
service as «no answer», so those tests pass either way; what they cost depended on somebody
else's server.

``tests/conftest.py`` calls ``block_outside`` once per process. A name that is not this machine then
fails to resolve at once, which is what the app sees on a tablet server without internet. (An
address given as digits is not looked up and so not blocked: no test uses one.)
"""

import ipaddress
import socket

_lookup = socket.getaddrinfo


def is_local(host: str | bytes | None) -> bool:
    """This machine: loopback, or no host at all (a server that binds every interface)."""
    name = host.decode() if isinstance(host, bytes) else host
    if not name or name == "localhost":
        return True
    try:
        address = ipaddress.ip_address(name)
    except ValueError:  # a name
        return False
    return address.is_loopback or address.is_unspecified


def block_outside() -> None:
    def local_only(host, *args, **kwargs):
        if not is_local(host):
            raise socket.gaierror(socket.EAI_NONAME, f"the tests reach no host outside this machine ({host})")
        return _lookup(host, *args, **kwargs)

    socket.getaddrinfo = local_only
