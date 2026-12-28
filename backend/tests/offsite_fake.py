"""A SharePoint folder on this machine's disk, behind an ``httpx`` transport: no network.

It answers the requests ``app/offsite_store.Folder`` sends and refuses what Graph refuses: a part
that is no multiple of 320 KiB or out of order, and a token sent to an upload or download host.

    fake.fail("PUT", "dump.age", 429, {"Retry-After": "7"})  # the next match answers that
    fake.lose("PUT", "dump.age")                             # applied, but the answer is lost
"""

import json
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

import httpx

DRIVE = "b!drive"
FOLDER = "folder-id"
SECRET = "an-app-secret"
_ITEM = re.compile(rf"/v1\.0/drives/{re.escape(DRIVE)}/items/([\w-]+)(?::/([^:/]+):?)?(/\w+)?")


class FakeSharePoint(httpx.AsyncBaseTransport):
    def __init__(self, root: Path, *, page_size: int = 200) -> None:
        self.root = root
        root.mkdir(parents=True, exist_ok=True)
        self.page_size = page_size
        self.seen: list[tuple[str, str]] = []
        #: What an injected failure answers.
        self.error_body: dict | None = None
        self.largest_body = 0
        #: The largest body a finished request still holds: one given as bytes, not streamed.
        self.largest_held = 0
        self._failures: list[tuple[str, str, int, dict[str, str]]] = []
        self._losses: list[tuple[str, str]] = []
        self._sessions: dict[str, tuple[Path, int]] = {}

    @property
    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=self)

    def fail(self, method: str, fragment: str, status: int, headers: dict[str, str] | None = None) -> None:
        self._failures.append((method, fragment, status, headers or {}))

    def lose(self, method: str, fragment: str) -> None:
        self._losses.append((method, fragment))

    def names(self, folder: str = "") -> list[str]:
        return sorted(p.name for p in (self.root / folder).iterdir() if p.is_file() and p.suffix != ".session")

    def writes(self) -> list[str]:
        return [url for method, url in self.seen if method in ("PUT", "DELETE")]

    # An item's id is its path below the root, in hex.
    def _path(self, item: str) -> Path:
        return self.root if item == FOLDER else self.root / bytes.fromhex(item[1:]).decode()

    def _item(self, path: Path) -> dict:
        kind = {"folder": {}} if path.is_dir() else {"file": {}}
        return {
            "id": "i" + path.relative_to(self.root).as_posix().encode().hex(),
            "name": path.name,
            "size": path.stat().st_size,
        } | kind

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        assert isinstance(request.stream, httpx.AsyncByteStream)
        body = b"".join([piece async for piece in request.stream])
        if isinstance(request.stream, httpx.ByteStream):
            self.largest_held = max(self.largest_held, len(body))
        assert int(request.headers.get("content-length", 0)) == len(body)
        return self._answer(request, body)

    def _answer(self, request: httpx.Request, body: bytes) -> httpx.Response:
        url = unquote(str(request.url))
        self.seen.append((request.method, url))
        self.largest_body = max(self.largest_body, len(body))
        for failure in self._failures:
            method, fragment, status, headers = failure
            if method == request.method and fragment in url:
                self._failures.remove(failure)
                return httpx.Response(
                    status, headers=headers, json=self.error_body or {"error": {"code": "accessDenied"}}
                )
        response = self._apply(request, body, url)
        for loss in self._losses:
            if loss[0] == request.method and loss[1] in url:
                self._losses.remove(loss)
                raise httpx.ReadError("connection lost", request=request)
        return response

    def _apply(self, request: httpx.Request, body: bytes, url: str) -> httpx.Response:
        host = urlsplit(url).netloc
        if host == "login.microsoftonline.com":
            if SECRET not in unquote(body.decode()):
                error = {"error": "invalid_client", "error_description": "AADSTS7000215: invalid secret"}
                return httpx.Response(401, json=error)
            return httpx.Response(200, json={"access_token": "token", "expires_in": 3600})
        if host in ("upload.example", "download.example"):
            if "authorization" in request.headers:
                return httpx.Response(400, json={"error": {"code": "tokenLeaked", "message": host}})
            name = url.split("?secret=")[1]
            if host == "download.example":
                return httpx.Response(200, content=(self.root / name).read_bytes())
            return self._part(request, body, name)
        if request.headers.get("authorization") != "Bearer token":
            return httpx.Response(401, json={"error": {"code": "unauthenticated", "message": "no token"}})

        match = _ITEM.fullmatch(urlsplit(url).path)
        if match is None:
            return httpx.Response(400, json={"error": {"code": "badRequest", "message": url}})
        item, child, action = match.groups()
        path = self._path(item) / child if child else self._path(item)
        if action == "/createUploadSession":
            name = path.relative_to(self.root).as_posix()
            path.with_name(path.name + ".session").write_bytes(b"")
            return httpx.Response(200, json={"uploadUrl": f"https://upload.example/up?secret={name}"})
        if action == "/content" and request.method == "PUT":
            path.write_bytes(body)
            return httpx.Response(201, json=self._item(path))
        if action == "/children" and request.method == "POST":
            made = path / json.loads(body)["name"]
            made.mkdir()
            return httpx.Response(201, json=self._item(made))
        if not path.exists():
            return httpx.Response(404, json={"error": {"code": "itemNotFound", "message": "not found"}})
        if action == "/content":
            name = path.relative_to(self.root).as_posix()
            return httpx.Response(302, headers={"Location": f"https://download.example/dl?secret={name}"})
        if action == "/children":
            start = int(request.url.params.get("skip", "0"))
            every = sorted(p for p in path.iterdir() if p.suffix != ".session")
            page: dict = {"value": [self._item(p) for p in every[start : start + self.page_size]]}
            if start + self.page_size < len(every):
                page["@odata.nextLink"] = str(request.url.copy_set_param("skip", start + self.page_size))
            return httpx.Response(200, json=page)
        if request.method == "DELETE":
            path.unlink()
            return httpx.Response(204)
        return httpx.Response(200, json=self._item(path))

    def _part(self, request: httpx.Request, body: bytes, name: str) -> httpx.Response:
        final = self.root / name
        partial = final.with_name(final.name + ".session")
        if not partial.exists():
            return httpx.Response(404, json={"error": {"code": "itemNotFound", "message": "session is over"}})
        have = partial.stat().st_size
        if request.method == "PUT":
            start, end, size = map(int, re.findall(r"\d+", request.headers["content-range"]))
            if start != have:
                return httpx.Response(416, json={"error": {"code": "invalidRange", "message": "already received"}})
            if end + 1 != size and (end + 1 - start) % (320 * 1024):
                return httpx.Response(400, json={"error": {"code": "invalidRange", "message": "not 320 KiB"}})
            with partial.open("ab") as file:
                file.write(body)
            have = end + 1
            if have == size:
                partial.replace(final)
                return httpx.Response(201, json=self._item(final))
        return httpx.Response(202, json={"nextExpectedRanges": [f"{have}-"]})
