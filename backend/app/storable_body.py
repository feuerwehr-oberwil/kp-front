"""The JSON body of the Einsatz routes, without what no database stores.

PostgreSQL refuses a zero byte and half an emoji (a lone surrogate) in ``text`` and ``jsonb``. As a
500 the device tried again for ever, and every later entry waited behind the one it could not
deliver. So the character is dropped and the entry stored, the rule of the alarm doors
(schemas · `_storable`). A router takes part with ``route_class=StorableRoute``: every JSON body of
its routes, nested data included, is clean before it is validated, hashed or compared.

⚠️ The device keeps its own text until it reads the server's. Nothing compares the two but the
check of a save sent as changes, which then answers 422 and gets the whole blob
(docs/sync-and-offline.md · «The difference instead of the blob»).
"""

import re
from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import Request, Response
from fastapi.routing import APIRoute

from .schemas import _storable

# How the two stand in a JSON text: escaped, or half an emoji as raw bytes. A whole emoji that is
# escaped matches too and only costs the walk. Two patterns, because each has a literal start that
# `re` can jump to: 2 ms for 5 MB, one pattern for both takes 19.
_ESCAPED = re.compile(rb"\\u(?:0000|[dD][89a-fA-F])")
_RAW = re.compile(rb"\xed[\xa0-\xbf]")


class _StorableRequest(Request):
    async def json(self) -> Any:
        value = await super().json()
        body = await self.body()
        return _storable(value) if _ESCAPED.search(body) or _RAW.search(body) else value


class StorableRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def storable(request: Request) -> Response:
            return await handler(_StorableRequest(request.scope, request.receive))

        return storable
