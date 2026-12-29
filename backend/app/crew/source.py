"""How the crew module fetches the station's files: only from the folder of the configured index.

``app.station_index`` keeps a listed path inside that folder. This keeps a redirect inside it too,
because the index's token and the station's data belong to that one place.
"""

import httpx

from ..credentials import get as credential
from ..roster_snapshot_ingest import source_kind


class OutsideFolderError(httpx.TransportError):
    pass


class FolderTransport(httpx.AsyncHTTPTransport):
    """Refuses every request outside the index's folder. httpx asks it again for each redirect."""

    def __init__(self, index_url: str) -> None:
        super().__init__()
        self._folder = httpx.URL(index_url.strip()).join(".")

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        url, folder = request.url, self._folder
        same_origin = (url.scheme, url.host, url.port) == (folder.scheme, folder.host, folder.port)
        # ``path`` is decoded, so «%2e%2e» counts as well
        if not same_origin or not url.path.startswith(folder.path) or ".." in url.path.split("/"):
            raise OutsideFolderError("outside the station's folder")
        return await super().handle_async_request(request)


def transport() -> FolderTransport | None:
    """For ``station_index``'s readers. None = the index is a local file."""
    index = credential("station_index_source")
    return FolderTransport(index) if source_kind(index) == "url" else None
