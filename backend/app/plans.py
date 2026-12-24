"""Objektpläne: the one write path for a Modul-PDF, and the pull from a snapshot store.

Two doors, one ID rule. A plan can arrive by hand (an admin uploading a PDF in the admin UI,
`PUT /api/objects/{id}/plans/{module}`) or by itself (the scheduled pull below). Both go
through :func:`store_plan`, so the dataset id (`plan:<obj>:<module>`), the storage key, the
version bump and the title fallback are decided in exactly one place — the pull cannot drift
into inventing its own identity scheme for the same plans.

**Why a pull.** Until now the system that maintains the plan library pushed into this
deployment holding its full ``ADMIN_SECRET`` — a credential for everything the admin API can
do, in a process that only ever needed to write plans. Inverted, the plan library publishes to
an S3-compatible bucket and this deployment reads it with a read-only key of its own; nothing
outside holds a credential for this one.

**Nothing about a provider is compiled in.** Endpoint, bucket, prefix, region and keys are all
env (``PLANS_S3_*``), path-style addressing, plain SigV4 — MinIO, Backblaze B2, a hosted
bucket or AWS itself all work, and a self-hoster is never told which to use.

**What the store publishes** (metadata only in the index, never bytes):

    plans/index.json                  {"generated_at": …, "plans": [{folder, module,
                                       filename, size, sha256, address_full?}, …]}
    plans/<folder>/<module>.pdf       the PDF

``folder`` is REQUIRED and is the field that resolves a row: it is matched against
``ObjectSite.source_key`` (see :func:`parse_index`, which refuses the whole index without it).
It is deliberately the station's own human key, not a UUID — re-deriving the publisher's UUID
is exactly what this field replaced. A publisher written against an older description of this
shape, emitting ``object_id``, produces an index that is refused on every single run.

**Fail-closed and fail-safe.** Unconfigured store → no job is scheduled and nothing here ever
runs. A malformed or incomplete index → the whole run is refused and nothing changes; an index
is a complete statement of what the store holds, and a partial one must not be able to touch
existing plans. **This module never deletes a plan.** A plan missing from the index is a plan
the operator still has, because the far more likely cause of a plan vanishing from an index is
a broken publish, not a decision.
"""

import hashlib
import hmac
import json
import logging
import re
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import quote, urlparse

import httpx
from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from . import storage
from .config import settings
from .models import ObjectSite, PlanAlignment, PlanRevision, ReferenceDataset
from .plan_floors import load_floors, replace_floors
from .plan_revision_info import revision_page_count

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------------------
# the lock order for plans, alignments, the SharePoint run and the merge tool
# ---------------------------------------------------------------------------------------
#
# Every transaction that writes a plan or an alignment takes its locks in this order:
#
#   1. lock_plan_maintenance   the writers that change MANY objects, or plans and the config row,
#                              in one transaction: a SharePoint run, the S3 pull (`pull_plans`),
#                              `admin_objects_repair merge --apply`, `admin_objects load`,
#                              `admin_geodata load`, the demo reset. First, before any row; so they
#                              never overlap.
#   2. the config row          `deployment_config.config_row(lock=True)`
#   3. lock_object_plans       «the plans of object X» – an advisory lock per object, NOT its row,
#                              several in id order
#   3b. lock_object_rows       the object ROW, FOR UPDATE – only a writer that may DELETE the
#                              object (a merge's loser, a re-keyed object, the organizer's last
#                              ref), after its 3
#   4. the plan rows           `plan:*` reference_datasets, plan_revisions, plan_alignments,
#                              plan_page_floors
#   5. the Einsatz rows        `incidents` – a lock class of its own, taken LAST by a SharePoint
#                              run: it re-points the Einsätze of a renamed object right before its
#                              commit, in id order under one deadline (sharepoint_sync ·
#                              _repoint_einsaetze). No ordinary Einsatz write takes 1–4 after it has
#                              locked its Einsatz row, so the run waits here only for such a write to
#                              end. (The demo reset deletes Einsätze before it takes 3, under 1.)
#
# A replacement (`store_plan`, the manifest load) and every alignment write that checks «is this
# revision still current» (`plan_approval.lock_current_revision`: approve, Geschosse, retry, the
# worker) take 3 before they read the dataset row. So the check and the write of an alignment
# never straddle a replacement: whoever comes second waits, re-reads, and an alignment write on
# the replaced revision is refused with 409. Under 1, a holder may take 2 and 3 in either order
# (a SharePoint run reaches the config row in several areas): no transaction without 1 holds 2
# together with 3 or 4. The organizer's ref removal takes 3b without 3 (it touches no plan row):
# first FOR NO KEY UPDATE, which a run's foreign-key share does not block, and FOR UPDATE only
# once it knows the object goes along with its last ref.
#
# A PLAIN OBJECT WRITE – the object mask, «Lage korrigieren» and its undo, the organizer's object
# PUT and the ref-only DELETE, the Modul-1 notes, a geocode – takes none of these. 3 is not its row, and a plan write
# holds only the foreign-key key-share lock on the object row, which its UPDATE does not wait
# for. It waits where it always did: for a merge or a re-key of that very object (3b), and for a
# run that is itself updating that row (its filing folder, an object it creates).
#
# WHO WAITS FOR A RUN, AND HOW LONG. A SharePoint run and an S3 pull are one transaction around
# network downloads: they hold 1 and the 3 of every object they stored a plan for, for minutes.
#
#   • an admin's request at the desk that takes 3 (`brief_lock_wait`: approve, reject, withdraw,
#     retry, Geschosse – reject and withdraw too, since a merge deletes the history they append to
#     –, a plan upload, `PUT /api/reference/plan:…`, a plan fetch) waits at most
#     LOCK_WAIT_MS, then answers 409 PLANS_BUSY with Retry-After and writes nothing – the browser
#     would give up at 20 s anyway, while its connection stayed out of the pool;
#   • the alignment worker waits at most WORKER_LOCK_WAIT_MS, gives the job back uncounted and
#     takes the next one (plan_alignment_worker · give_back), so one held object does not stall
#     the queue;
#   • a second run – a scheduled tick, the SharePoint button, the S3 pull – does not wait for 1 at
#     all (`try_plan_maintenance`): it is skipped, and the button says «läuft bereits»;
#   • the maintenance writers themselves (the run, the pull, the CLI tools, the demo reset) wait
#     without a bound – they are the reason the others give up, and no request waits behind them.

#: the key of lock 1 – any 64-bit number that no other `pg_advisory_*` caller uses
_PLAN_MAINTENANCE = "kp-front:plan-maintenance"
#: the namespace of lock 3, one key per object id
_OBJECT_PLANS = "kp-front:object-plans:"


def _postgres(db: AsyncSession) -> bool:
    return db.bind.dialect.name == "postgresql"


async def lock_plan_maintenance(db: AsyncSession) -> None:
    """Lock 1 of the order above, held to the end of the transaction. Take it OUTSIDE any savepoint:
    a rolled-back savepoint gives up the locks taken inside it. PostgreSQL only – SQLite (the local
    suite) has no advisory locks and runs one writer at a time."""
    if _postgres(db):
        await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(_PLAN_MAINTENANCE, 0))))


async def try_plan_maintenance(db: AsyncSession) -> bool:
    """Lock 1 without waiting: False while another transaction holds it. For the scheduled runs and
    the admin's button, which skip a run rather than queue behind one. True on SQLite."""
    if not _postgres(db):
        return True
    got = await db.execute(select(func.pg_try_advisory_xact_lock(func.hashtextextended(_PLAN_MAINTENANCE, 0))))
    return bool(got.scalar_one())


async def lock_object_plans(db: AsyncSession, *object_ids: uuid.UUID) -> None:
    """Lock 3 of the order above: «the plans of» these objects, to the end of the transaction, in id
    order, so two callers that lock the same pair cannot deadlock on it. An advisory lock and not
    the object row, so a plain object write never meets it. PostgreSQL only."""
    if _postgres(db):
        for object_id in sorted(set(object_ids)):
            key = func.hashtextextended(f"{_OBJECT_PLANS}{object_id}", 0)
            await db.execute(select(func.pg_advisory_xact_lock(key)))


async def lock_object_rows(db: AsyncSession, *object_ids: uuid.UUID) -> None:
    """Lock 3b of the order above: these object ROWS FOR UPDATE, in id order – for a writer that may
    delete them. A foreign-key writer (a position event, a visit) then waits before it holds the
    key-share lock the delete would have to wait for."""
    await db.execute(
        select(ObjectSite.id).where(ObjectSite.id.in_(object_ids)).order_by(ObjectSite.id).with_for_update()
    )


#: How long an admin's request waits for a lock before it gives up (`brief_lock_wait`). Long enough
#: for another admin's ordinary save, short against a run that holds the plans for minutes. Read
#: at call time, so a test can shorten it.
LOCK_WAIT_MS = 5000
#: …and the alignment worker's, before it gives its job back (plan_alignment_worker)
WORKER_LOCK_WAIT_MS = 2000
#: the Retry-After of a busy 409 – the one signal `admin_objects push` retries on
BUSY_RETRY_AFTER_S = 30
#: the refusal for a request about an object's plans or alignments while a run holds them
PLANS_BUSY = "Die Pläne dieses Objekts werden gerade synchronisiert – in ein paar Minuten erneut versuchen."
#: the SharePoint button while another run (or a merge, a load) holds lock 1
RUN_BUSY = "Ein Abgleich der Pläne läuft bereits – in ein paar Minuten erneut versuchen."


async def limit_lock_wait(db: AsyncSession, ms: int) -> None:
    """This transaction gives up any lock wait after ``ms`` (SQLSTATE 55P03, `lock_wait_exceeded`).

    ``SET LOCAL``: it ends with the transaction – commit or rollback – so a pooled connection
    hands none of it to the next request. PostgreSQL only."""
    if _postgres(db):
        await db.execute(text(f"SET LOCAL lock_timeout = {int(ms)}"))


def lock_wait_exceeded(exc: BaseException) -> bool:
    """The statement gave up waiting for a lock under `limit_lock_wait`."""
    return isinstance(exc, DBAPIError) and getattr(exc.orig, "sqlstate", None) == "55P03"


@asynccontextmanager
async def brief_lock_wait(db: AsyncSession) -> AsyncIterator[None]:
    """Wrap the whole body of a desk request that takes lock 3 (an alignment decision, a plan
    upload or fetch):

        async with brief_lock_wait(db):
            ...

    Every lock wait inside (and the flush at its end) gives up after LOCK_WAIT_MS; then the
    transaction is rolled back and the request answers 409 PLANS_BUSY, which the Verwaltung shows
    as it is (admin/apiErrors), with a ``Retry-After`` that tells a machine client this 409 passes
    (`admin_objects push` waits and asks again). Enter it before the first statement that can wait.
    """
    await limit_lock_wait(db, LOCK_WAIT_MS)
    try:
        yield
        await db.flush()
    except DBAPIError as exc:
        if not lock_wait_exceeded(exc):
            raise
        await db.rollback()
        raise HTTPException(
            status_code=409, detail=PLANS_BUSY, headers={"Retry-After": str(BUSY_RETRY_AFTER_S)}
        ) from exc


# ---------------------------------------------------------------------------------------
# the one write path (shared by the manual upload and the pull)
# ---------------------------------------------------------------------------------------


class ObjectGoneError(HTTPException):
    """`store_plan`'s object was deleted while it waited for it: a 404 to an HTTP caller, an object
    a run skips."""

    def __init__(self) -> None:
        super().__init__(status_code=404, detail="Objekt nicht gefunden")


async def store_plan(
    db: AsyncSession,
    obj: ObjectSite,
    module: str,
    data: bytes,
    *,
    content_type: str = "application/pdf",
    title: str | None = None,
    source_note: str | None = None,
    actor_id: uuid.UUID | None = None,
    source_type: str = "uploaded",
    source_digest: str | None = None,
    fetch_url: str | None = None,
) -> ReferenceDataset:
    """Upsert one Modul-PDF: write the blob, create or bump the `plan:<obj>:<module>` dataset.

    `title`/`source_note` are only applied when given, so an automated refresh never wipes a
    label an admin typed. `source_type` records which door the bytes came in through
    ('uploaded' by hand, 'snapshot' from the store) and shows up in the admin data view.

    Every distinct byte version is pinned as an immutable `PlanRevision` (an incident may bind
    to it and re-download it long after a replacement) and queues one pending `PlanAlignment`
    job for the server-side preparation. Identical bytes update metadata only — no new
    revision, no version bump, and no reset of an alignment somebody already reviewed.
    """
    ds_id = f"plan:{obj.id}:{module}"
    # lock 3 BEFORE the dataset is read: an alignment decision on the outgoing revision either
    # commits first or waits for this replacement and is refused (the lock order above)
    await lock_object_plans(db, obj.id)
    # …and the object may have gone while this waited (a merge folded it away, the organizer's last
    # ref took it along): FOR KEY SHARE waits for a delete in flight and then finds no row – say so,
    # not a foreign-key 500. Asked by id, not by reloading `obj`, which would drop the caller's
    # unflushed changes to it.
    there = select(ObjectSite.id).where(ObjectSite.id == obj.id).with_for_update(read=True, key_share=True)
    if (await db.execute(there)).scalar_one_or_none() is None:
        raise ObjectGoneError()
    # populate_existing: a caller may have loaded the row before the lock (api/reference does)
    ds = (
        await db.execute(
            select(ReferenceDataset).where(ReferenceDataset.id == ds_id).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    digest = hashlib.sha256(data).hexdigest()

    def apply_metadata(ds: ReferenceDataset) -> None:
        # a row from before plans had an object is this object's by its id: link it, so no
        # revision or alignment job ever hangs off a plan with no object (and so no lock 3)
        ds.object_id = ds.object_id or obj.id
        ds.module = ds.module or module
        # this path writes only PDFs; a legacy row the generic upload stored as JSON would otherwise
        # stay "geojson" (with its feature count), and every plan reader – `admin_objects show`, the
        # visit and station plan lists – asks for "pdf"
        ds.kind = "pdf"
        ds.feature_count = None
        ds.title = title or ds.title or f"{obj.name} – {module}"
        ds.source_note = source_note if source_note is not None else ds.source_note
        ds.source_type = source_type
        ds.source_digest = source_digest
        if fetch_url is not None:
            ds.fetch_url = fetch_url
        ds.updated_by = actor_id

    if ds is not None:
        current = await db.get(PlanRevision, (ds_id, ds.current_version))
        if current is not None and current.content_digest == digest and storage.exists(current.storage_key):
            # Same bytes, already pinned: a metadata refresh, not a new version. Nothing about
            # the sheet changed, so a reviewed/approved alignment must not be re-queued either.
            apply_metadata(ds)
            await db.flush()
            await db.refresh(ds)
            return ds

    key = storage.new_key(f"plans/{obj.id}", f"-{module}.pdf")
    storage.put_bytes(key, data)
    # Rollback removes the unpublished blob. Old blobs are NOT deleted on commit any more:
    # the plan_revisions rows pin them, and an incident's bound sheet keeps re-downloading its
    # exact original after any number of replacements.
    storage.created_in_transaction(db, key)

    if ds is None:
        ds = ReferenceDataset(id=ds_id, object_id=obj.id, module=module, kind="pdf", current_version=1)
        db.add(ds)
    else:
        # A dataset from before the revision era: pin the outgoing original under its current
        # version FIRST, so «version N» stays downloadable across its first replacement.
        if ds.storage_key and await db.get(PlanRevision, (ds_id, ds.current_version)) is None:
            db.add(
                PlanRevision(
                    dataset_id=ds_id,
                    version=ds.current_version,
                    storage_key=ds.storage_key,
                    content_digest=ds.source_digest,
                    content_type=ds.content_type or "application/pdf",
                    size_bytes=ds.size_bytes,
                )
            )
        ds.current_version += 1
    apply_metadata(ds)
    ds.storage_key = key
    ds.content_type = content_type
    ds.size_bytes = len(data)
    # ⚠️ STAGED flushes, dataset → revision → job. No relationship() ties these mappers, so a
    # single flush may emit the rows in any inter-mapper order — on Postgres the alignment
    # arrived before its revision and the whole write died on the FK (SQLite's tests never
    # noticed; it doesn't enforce it there). All three still commit or roll back together.
    await db.flush()
    db.add(
        PlanRevision(
            dataset_id=ds_id,
            version=ds.current_version,
            storage_key=key,
            content_digest=digest,
            content_type=content_type,
            size_bytes=len(data),
        )
    )
    await db.flush()
    # One pending job per new revision; the worker prepares it, an admin publishes it. A floor
    # pack's page → Geschoss list follows onto the replacement when it still has the same
    # number of pages (a re-export of the same building), and the fit is queued on the same
    # floor page; a different page count means the admin assigns anew.
    previous_floors = await load_floors(db, ds_id, ds.current_version - 1) if ds.current_version > 1 else []
    fit_page = 0
    if previous_floors:
        prev = await db.get(PlanRevision, (ds_id, ds.current_version - 1))
        prev_count = await revision_page_count(prev.storage_key) if prev else None
        if prev_count is not None and prev_count == await revision_page_count(key, fresh=True):
            await replace_floors(db, ds_id, ds.current_version, previous_floors)
            prev_row = (
                await db.execute(
                    select(PlanAlignment).where(
                        PlanAlignment.dataset_id == ds_id, PlanAlignment.plan_version == ds.current_version - 1
                    )
                )
            ).scalar_one_or_none()
            fit_page = prev_row.page if prev_row and any(f.page == prev_row.page for f in previous_floors) else 0
    db.add(PlanAlignment(dataset_id=ds_id, plan_version=ds.current_version, page=fit_page))
    await db.flush()
    await db.refresh(ds)
    return ds


# ---------------------------------------------------------------------------------------
# snapshot store (S3-compatible, read-only)
# ---------------------------------------------------------------------------------------

# Fail-closed: all four have to be present. Nothing partial counts as configured — half a
# credential would fail per request instead of staying off.
plans_pull_enabled = lambda: bool(  # noqa: E731
    settings.plans_s3_endpoint
    and settings.plans_s3_bucket
    and settings.plans_s3_access_key_id
    and settings.plans_s3_secret_access_key
)

INDEX_PATH = "plans/index.json"
INDEX_MAX_BYTES = 8 * 1024 * 1024  # an index of tens of thousands of plans is still far below this
_MODULE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$")  # fits models.ReferenceDataset.module
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()


def plan_max_bytes() -> int:
    """The size cap a pulled plan is held to — the SAME one the upload path is held to
    (`MAX_UPLOAD_MB`, enforced as a request-body cap in main.py). A plan the admin UI could
    not have uploaded must not enter through the back door either, and a second knob would
    only be a second thing to get wrong."""
    return settings.max_upload_mb * 1024 * 1024


@dataclass(frozen=True)
class PlanEntry:
    """One validated row of `plans/index.json`."""

    #: The PUBLISHER's object id. Used for one thing only — locating the bytes in the
    #: store, whose layout it defines. It is NOT this deployment's object id and must
    #: never be matched against one: the two id spaces overlap by zero.
    object_id: uuid.UUID
    #: The station's own stable key for the object (the index's ``folder``). This is what
    #: resolves the row to a local `ObjectSite`, via `ObjectSite.source_key`.
    source_key: str
    module: str
    filename: str
    size: int
    sha256: str
    address_full: str | None

    @property
    def path(self) -> str:
        return f"plans/{self.object_id}/{self.filename}"

    def dataset_id_for(self, local_object_id: uuid.UUID) -> str:
        """The dataset id in THIS deployment's id space.

        Built from the local object, never from `object_id`. Both front doors have to
        mint the same id for the same plan — `admin_objects` writes
        ``plan:<local id>:<module>`` — and an id derived from the publisher's UUID would
        make the upload door and the pull door create two datasets for one plan, which is
        the duplicate-on-switchover failure the manual/pull split was designed to avoid.
        """
        return f"plan:{local_object_id}:{self.module}"


def parse_index(raw: bytes) -> list[PlanEntry]:
    """Validate the whole index up front, or raise `ValueError` and change nothing.

    Every field is checked before a single byte is downloaded, because the alternative —
    ingesting the good rows of a bad index — quietly turns a broken publish into a partial
    plan library, which is the failure an operator cannot see at 3am.
    """
    try:
        doc = json.loads(raw)
    except (ValueError, TypeError) as e:
        raise ValueError(f"index is not valid JSON: {e}") from e
    if not isinstance(doc, dict):
        raise ValueError("index must be a JSON object")
    rows = doc.get("plans")
    if not isinstance(rows, list):
        raise ValueError("index has no 'plans' list")
    if not rows:
        raise ValueError("index lists no plans at all — refusing (a store that holds none is a broken publish)")

    entries: list[PlanEntry] = []
    seen: set[str] = set()
    for i, row in enumerate(rows):
        where = f"plans[{i}]"
        if not isinstance(row, dict):
            raise ValueError(f"{where} is not an object")
        try:
            object_id = uuid.UUID(str(row.get("object_id")))
        except (ValueError, AttributeError, TypeError) as e:
            raise ValueError(f"{where}: object_id {row.get('object_id')!r} is not a UUID") from e
        source_key = row.get("folder")
        if not isinstance(source_key, str) or not source_key.strip():
            raise ValueError(
                f"{where}: 'folder' is missing or empty. It is the station key this plan is "
                f"matched on (ObjectSite.source_key); without it the row can only be resolved "
                f"by re-deriving the publisher's UUID, which is what this field replaced."
            )
        source_key = source_key.strip()
        module = row.get("module")
        if not isinstance(module, str) or not _MODULE_RE.match(module):
            raise ValueError(f"{where}: module {module!r} is missing or not a plain slug")
        filename = row.get("filename")
        if not isinstance(filename, str) or not filename.lower().endswith(".pdf"):
            raise ValueError(f"{where}: filename {filename!r} is missing or not a .pdf")
        if "/" in filename or "\\" in filename or ".." in filename:
            raise ValueError(f"{where}: filename {filename!r} must be a bare name, not a path")
        size = row.get("size")
        if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
            raise ValueError(f"{where}: size {size!r} is missing or not a positive integer")
        sha256 = row.get("sha256")
        if not isinstance(sha256, str) or not _SHA256_RE.match(sha256):
            raise ValueError(f"{where}: sha256 {sha256!r} is missing or not 64 lowercase hex chars")
        address_full = row.get("address_full")
        if address_full is not None and not isinstance(address_full, str):
            raise ValueError(f"{where}: address_full must be a string when present")
        entry = PlanEntry(object_id, source_key, module, filename, size, sha256, address_full)
        # Dedupe on (station key, module) — the identity the row actually asserts. The
        # dataset id cannot be used here: it is not knowable until the row is resolved to
        # a local object, which happens later and may not happen at all.
        marker = f"{source_key}\x00{module}"
        if marker in seen:
            raise ValueError(f"{where}: folder {source_key!r} module {module!r} appears twice")
        seen.add(marker)
        entries.append(entry)
    return entries


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


def _signed_get(path: str, *, now: datetime | None = None) -> tuple[str, dict[str, str]]:
    """URL + AWS SigV4 headers for a GET of `<prefix><path>`, path-style addressing.

    Forty lines instead of an SDK dependency measured in tens of megabytes, for two GETs of
    two public-shaped objects. The algorithm is frozen by its specification and implemented
    identically by every S3-compatible service, which is exactly why it is safe to sign here.
    """
    now = now or datetime.now(UTC)
    endpoint = settings.plans_s3_endpoint.rstrip("/")
    host = urlparse(endpoint).netloc
    prefix = settings.plans_s3_prefix.strip("/")
    key = f"{prefix}/{path}" if prefix else path
    canonical_uri = "/" + quote(f"{settings.plans_s3_bucket}/{key}", safe="/")

    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    headers = {"host": host, "x-amz-content-sha256": _EMPTY_SHA256, "x-amz-date": amz_date}
    signed_headers = "host;x-amz-content-sha256;x-amz-date"
    canonical_headers = "".join(f"{k}:{headers[k]}\n" for k in ("host", "x-amz-content-sha256", "x-amz-date"))
    canonical_request = f"GET\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{_EMPTY_SHA256}"

    scope = f"{date_stamp}/{settings.plans_s3_region}/s3/aws4_request"
    string_to_sign = f"AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{hashlib.sha256(canonical_request.encode()).hexdigest()}"
    k_date = _sign(f"AWS4{settings.plans_s3_secret_access_key}".encode(), date_stamp)
    k_region = _sign(k_date, settings.plans_s3_region)
    k_service = _sign(k_region, "s3")
    signature = hmac.new(_sign(k_service, "aws4_request"), string_to_sign.encode(), hashlib.sha256).hexdigest()
    headers["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={settings.plans_s3_access_key_id}/{scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return f"{endpoint}{canonical_uri}", headers


class TooLargeError(Exception):
    """The response body passed the caller's cap; nothing was kept."""


async def get_object(client: httpx.AsyncClient, path: str, *, max_bytes: int) -> bytes:
    """GET one object from the store, refusing to buffer more than `max_bytes`.

    Streamed and capped rather than `.read()`: the index states each plan's size, but the
    index is the thing we are least entitled to trust, so the cap is enforced against the
    bytes actually arriving.
    """
    url, headers = _signed_get(path)
    buf = bytearray()
    async with client.stream("GET", url, headers=headers) as resp:
        resp.raise_for_status()
        async for chunk in resp.aiter_bytes():
            buf += chunk
            if len(buf) > max_bytes:
                raise TooLargeError(path)
    return bytes(buf)


async def _ingest(db: AsyncSession, client: httpx.AsyncClient, entry: PlanEntry, obj: ObjectSite) -> str:
    """Bring one index entry into the deployment. Returns 'unchanged' | 'updated' | 'skipped'."""
    dataset_id = entry.dataset_id_for(obj.id)
    ds = (await db.execute(select(ReferenceDataset).where(ReferenceDataset.id == dataset_id))).scalar_one_or_none()
    # Already have exactly these bytes? Then no download — that is the whole point of the
    # index carrying checksums. `storage.exists` keeps a lost blob from staying lost.
    if ds is not None and ds.source_digest == entry.sha256 and ds.storage_key and storage.exists(ds.storage_key):
        return "unchanged"

    if entry.size > plan_max_bytes():
        logger.warning(
            "Objektplan-Pull: %s (%s) is %.1f MB, over the %d MB upload cap — skipped, not fetched",
            dataset_id,
            entry.address_full or "?",
            entry.size / (1024 * 1024),
            settings.max_upload_mb,
        )
        return "skipped"

    try:
        data = await get_object(client, entry.path, max_bytes=plan_max_bytes())
    except TooLargeError:
        logger.warning(
            "Objektplan-Pull: %s exceeded the %d MB cap while downloading (the index understated it) — skipped",
            dataset_id,
            settings.max_upload_mb,
        )
        return "skipped"
    except httpx.HTTPError as e:
        logger.warning("Objektplan-Pull: %s could not be fetched (%s) — skipped, keeping what we have", entry.path, e)
        return "skipped"

    got = hashlib.sha256(data).hexdigest()
    if got != entry.sha256:
        logger.warning(
            "Objektplan-Pull: %s checksum mismatch (index %s, got %s) — skipped, keeping what we have",
            dataset_id,
            entry.sha256[:12],
            got[:12],
        )
        return "skipped"
    if not data.startswith(b"%PDF-"):
        logger.warning("Objektplan-Pull: %s is not a PDF — skipped", dataset_id)
        return "skipped"

    try:
        await store_plan(
            db,
            obj,
            entry.module,
            data,
            title=None,  # keep whatever the object/admin already calls it
            source_type="snapshot",
            source_digest=entry.sha256,
            fetch_url=f"{settings.plans_s3_bucket}/{entry.path}",
        )
    except ObjectGoneError:
        logger.warning("Objektplan-Pull: the object of %s was deleted meanwhile — skipped", dataset_id)
        return "skipped"
    return "updated"


async def pull_plans(db: AsyncSession) -> dict[str, int | str]:
    """One scheduled run: read the index, fetch only what changed, upsert it.

    Never raises for a store problem — a refused run leaves the deployment exactly as it was,
    which for object plans is always the safe direction: yesterday's plan opens, a missing one
    does not.
    """
    if not plans_pull_enabled():
        return {"status": "disabled"}
    counts = {"updated": 0, "unchanged": 0, "skipped": 0}
    async with httpx.AsyncClient(timeout=120.0) as client:
        try:
            entries = parse_index(await get_object(client, INDEX_PATH, max_bytes=INDEX_MAX_BYTES))
        except (httpx.HTTPError, TooLargeError) as e:
            logger.warning("Objektplan-Pull: index unreachable (%s) — nothing changed", e)
            return {"status": "unreachable"}
        except ValueError as e:
            logger.error("Objektplan-Pull: refusing the whole run — %s. Nothing changed.", e)
            return {"status": "refused"}

        # one transaction over many objects (the lock order above); a run already going is enough
        if not await try_plan_maintenance(db):
            return {"status": "busy"}  # the scheduler counts and logs it (scheduler · _note_skip)
        objs = {
            o.source_key: o
            for o in (
                await db.execute(select(ObjectSite).where(ObjectSite.source_key.in_([e.source_key for e in entries])))
            ).scalars()
        }
        for entry in entries:
            obj = objs.get(entry.source_key)
            if obj is None:
                # Objects are not created here: the index carries an address, not a name or
                # coordinates. An unknown key means the object side has not been loaded yet —
                # or the importer has not set `source_key` on it. Both are operator-visible
                # states, which is the point of matching on a recorded key rather than a
                # derived id: this line names the key that did not match.
                logger.warning(
                    "Objektplan-Pull: no Einsatzobjekt with source_key %r (%s) — %s skipped",
                    entry.source_key,
                    entry.address_full or "address unknown",
                    entry.module,
                )
                counts["skipped"] += 1
                continue
            counts[await _ingest(db, client, entry, obj)] += 1
    # Deliberately no deletion pass: see the module docstring.
    return {"status": "ok", **counts}


def _object_of(dataset_id: str) -> uuid.UUID | None:
    """The local object id inside `plan:<object>:<module>`, or None if it isn't one."""
    parts = dataset_id.split(":", 2)
    if len(parts) != 3 or parts[0] != "plan":
        return None
    try:
        return uuid.UUID(parts[1])
    except ValueError:
        return None


def _module_of(dataset_id: str) -> str:
    parts = dataset_id.split(":", 2)
    return parts[2] if len(parts) == 3 else ""


def plan_identity(dataset_id: str) -> tuple[uuid.UUID, str] | None:
    """Read an object plan's identity, including module labels already accepted by the upload and CLI."""
    object_id, module = _object_of(dataset_id), _module_of(dataset_id)
    if object_id is None or not module or f"plan:{object_id}:{module}" != dataset_id:
        return None
    return object_id, module


def plan_target(dataset_id: str) -> tuple[uuid.UUID, str] | None:
    """Recognize canonical ids with module slugs eligible for the reference route's plan write path."""
    target = plan_identity(dataset_id)
    return target if target and _MODULE_RE.match(target[1]) else None


async def pull_one_plan(db: AsyncSession, dataset_id: str) -> dict[str, str]:
    """Pull a single `plan:<obj>:<module>` on demand (the admin fetch trigger).

    Same index, same validation, same write path as the scheduled run — an operator pressing
    the button gets the mechanism, not a shortcut around it.
    """
    async with httpx.AsyncClient(timeout=120.0) as client:
        entries = parse_index(await get_object(client, INDEX_PATH, max_bytes=INDEX_MAX_BYTES))
        # `dataset_id` is `plan:<local object>:<module>`, so the local object is known here
        # and its `source_key` is what identifies the row in the index.
        local = (
            await db.execute(select(ObjectSite).where(ObjectSite.id == _object_of(dataset_id)))
        ).scalar_one_or_none()
        entry = (
            None
            if local is None or not local.source_key
            else next(
                (e for e in entries if e.source_key == local.source_key and e.module == _module_of(dataset_id)),
                None,
            )
        )
        if entry is None:
            return {"status": "absent", "dataset_id": dataset_id}
        obj = (
            await db.execute(select(ObjectSite).where(ObjectSite.source_key == entry.source_key))
        ).scalar_one_or_none()
        if obj is None:
            return {"status": "unknown_object", "dataset_id": dataset_id}
        return {"status": await _ingest(db, client, entry, obj), "dataset_id": dataset_id}
