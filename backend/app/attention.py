"""«Braucht Aufmerksamkeit» – the ONE list of what a person has to look at (hunt 11.12.2026,
kp-front-1).

Every failure below used to wait until somebody opened the admin UI or read the Railway log: an
expired SharePoint secret stopped the Einsatz-Ablage for every Einsatz and nothing said so. One
list, read by two outlets, no new system:

* the admin System tab's top card (``GET /api/system`` · ``attention``), and
* the heartbeat (``scheduler · _heartbeat``): a non-empty list fails the external monitor with the
  list as the body, so the alert mail carries the reason (``heartbeat_items``).

Each source is one query on state the app already keeps:

* **Einsatz-Ablage** – a delivery ``failed`` (a person has to look), still ``pending`` with an
  error after ``ARCHIVE_STUCK_ATTEMPTS`` tries (failing for more than 6 h), or
  ``pending`` and untouched for ``ARCHIVE_STUCK_AFTER`` (no credentials: the worker claims
  nothing). Only for an Einsatz that still owes its filing – reopened or made an Übung, it
  owes nothing (incident_archive · is_filed).
* **Rapport nicht gespeichert** – each Einsatz whose newest Rapport-PDF the Ablage could not keep
  (its ``connector_state.report_keep_name`` row), until a later keep of that Einsatz works.
  The download went out, so nothing else says the Ablage holds an older Rapport or none (Astra
  hunt kp-front-14).
* **Drucken** – print jobs ``failed`` in the last ``PRINT_WINDOW``.
* **Verbindungen** – a configured connector or webhook receiver whose last attempt failed and that
  has not worked for ``CONNECTOR_GRACE`` (the same rows the System tab's table shows). The print
  agent's «offline» is left out: the station PC is often off.
* **Meldung nicht zugestellt** – a webhook receiver that works again, but whose last delivery
  that gave up (``detail.missed``, app/webhooks.py · _record) is younger than ``MISSED_WINDOW``:
  that event never arrived, and the next success no longer hides it (Astra hunt kp-front-17).
* **Sicherung** – the encrypted off-site backup is switched on and has not succeeded for
  ``BACKUP_OVERDUE``, counted from the switch-on if that is later (never noted: at once), or it
  works but could not delete the old sets.
* **Speicher** – the volume with the photos and plans has less than ``DISK_LOW`` free, until it has
  ``DISK_GOOD`` again: two levels, so that a volume at the limit is one notice and not one per photo.
* **App-Fehler** – the last client error a device reported (``connector_state.CLIENT_ERRORS``),
  for ``CLIENT_ERRORS_WINDOW``. The card shows it; the heartbeat does NOT – the report endpoint
  takes no login, so anybody could turn the monitor red with it, and a render glitch on one
  phone is no station outage.

The monitor's mail leaves the station (``Item.line``): it names the area, count and time only.
The error texts stay on the card – an Ablage error can carry an Einsatz's SharePoint path, a
refused roster snapshot a personnel number.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

import anyio
from sqlalchemy import Uuid, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from . import connector_state, offsite_backup, storage
from .models import ConnectorState, Incident, IncidentArchiveDelivery, PrintJob

#: A pending delivery that failed this often has failed for more than 6 h: the backoff waits
#: 1 · 5 · 15 · 60 · 360 min (object_visit_sharepoint · BACKOFF_SECONDS), so the 6th try comes
#: 7 h 21 min after the first failure.
ARCHIVE_STUCK_ATTEMPTS = 6
#: A pending delivery nobody touched this long is not being worked on.
ARCHIVE_STUCK_AFTER = timedelta(hours=6)
#: A failing connector that worked less than this long ago is a blip, not yet a person's job.
CONNECTOR_GRACE = timedelta(minutes=30)
PRINT_WINDOW = timedelta(hours=24)
#: How long a webhook event that never arrived stays on the list: later deliveries do not repair it.
MISSED_WINDOW = timedelta(hours=24)
CLIENT_ERRORS_WINDOW = timedelta(hours=24)
BACKUP_OVERDUE = timedelta(days=2)
#: Free share of the storage volume that puts it on the list, and the share that takes it off again.
DISK_LOW = 0.10
DISK_GOOD = 0.12
#: The free percent while the volume is on the list. A restart forgets it, which only matters between the
#: two levels.
_disk_low: int | None = None

Area = Literal["archive", "report_keep", "print", "connector", "webhook_missed", "backup", "disk", "client_errors"]


@dataclass(frozen=True)
class Item:
    """One row of the list. `since`: the oldest affected Einsatz (archive), the oldest miss
    (report_keep), the miss (webhook_missed), the first failed job (print), the last success
    (connector, backup – null if it never worked), the last report (client errors). `connector` is the
    `/api/system` connector id; `detail` a webhook's host, or an unreadable webhook address's
    1-based position, «cleanup» for a backup that only failed to delete old sets, or the free percent
    of the disk."""

    area: Area
    count: int
    since: datetime | None
    error: str | None = None
    connector: str | None = None
    detail: str | None = None

    def as_json(self) -> dict:
        return {
            "area": self.area,
            "count": self.count,
            "since": self.since.isoformat() if self.since else None,
            "error": self.error,
            "connector": self.connector,
            "detail": self.detail,
        }

    def line(self) -> str:
        """One plain line for the monitor's alert mail (an operator reads it, not a member).
        No error text: it can carry Einsatz or personnel data (module docstring)."""
        what = {
            "archive": f"Einsatz-Ablage: {self.count} Einsatz/Einsätze nicht abgelegt",
            "report_keep": f"Einsatz-Ablage: neuster Rapport von {self.count} Einsatz/Einsätzen nicht gespeichert",
            "print": f"Drucken: {self.count} Auftrag/Aufträge fehlgeschlagen",
            "connector": f"Verbindung {self.connector}{f' ({self.detail})' if self.detail else ''}: fehlgeschlagen",
            "webhook_missed": f"Webhook {self.detail}: eine Meldung nicht zugestellt",
            "backup": "Externe Sicherung: "
            + ("alte Sicherungen nicht gelöscht" if self.detail == "cleanup" else "überfällig"),
            "disk": f"Speicher für Fotos und Pläne: nur noch {self.detail} % frei",
            "client_errors": "App-Fehler auf einem Gerät",
        }[self.area]
        since = f" seit {self.since:%Y-%m-%d %H:%M} UTC" if self.since else ""
        return what + since


async def attention_items(db: AsyncSession, *, connectors: list[dict] | None = None) -> list[Item]:
    """The list, oldest concern first within each area. `connectors`: the System tab's rows when
    the caller has them already (api/system · connector_rows)."""
    now = datetime.now(UTC)
    items: list[Item] = []

    archive = IncidentArchiveDelivery
    owed = select(Incident.id).where(Incident.is_archived.is_(True), Incident.is_exercise.is_(False))
    stuck = and_(
        archive.incident_id.in_(owed),
        or_(
            archive.state == "failed",
            and_(
                archive.state == "pending",
                or_(
                    and_(archive.last_error.is_not(None), archive.attempts >= ARCHIVE_STUCK_ATTEMPTS),
                    archive.updated_at < now - ARCHIVE_STUCK_AFTER,
                ),
            ),
        ),
    )
    count, oldest = (
        await db.execute(
            select(func.count(func.distinct(archive.incident_id)), func.min(archive.created_at)).where(stuck)
        )
    ).one()
    if count:
        error = (
            await db.execute(select(archive.last_error).where(stuck).order_by(archive.updated_at.desc()).limit(1))
        ).scalar()
        items.append(Item("archive", count, oldest, error))

    # one row per Einsatz (connector_state · report_keep_name); a deleted Einsatz owes nothing
    misses = (
        await db.execute(
            select(ConnectorState.last_attempt_at, ConnectorState.last_error)
            .join(Incident, Incident.id == ConnectorState.detail["incident"].astext.cast(Uuid))
            .where(
                ConnectorState.name.startswith(connector_state.REPORT_KEEP_PREFIX),
                ConnectorState.last_error.is_not(None),
            )
            .order_by(ConnectorState.last_attempt_at.desc())
        )
    ).all()
    if misses:
        items.append(Item("report_keep", len(misses), misses[-1].last_attempt_at, misses[0].last_error))

    job = PrintJob
    failed = and_(job.status == "failed", job.finished_at >= now - PRINT_WINDOW)
    count, first = (await db.execute(select(func.count(), func.min(job.finished_at)).where(failed))).one()
    if count:
        error = (await db.execute(select(job.error).where(failed).order_by(job.finished_at.desc()).limit(1))).scalar()
        items.append(Item("print", count, first, error))

    if connectors is None:
        from .api.system import connector_rows

        connectors = await connector_rows(db)
    for row in connectors:
        missed = (row.get("counts") or {}).get("missed") if row["id"] == "outbound_webhook" else None
        missed_at = _parsed(missed["at"]) if missed else None
        if missed and row["state"] == "online" and missed_at is not None and now - missed_at < MISSED_WINDOW:
            items.append(Item("webhook_missed", 1, missed_at, missed.get("error"), row["id"], row["detail"]))
            continue
        if not row["configured"] or row["state"] != "offline" or row["id"] == "print_relay":
            continue
        last_success = _parsed(row["lastSuccess"])
        if last_success is not None and now - last_success < CONNECTOR_GRACE:
            continue
        detail = row["detail"] if row["id"] != "outbound_webhook_unreadable" else str(row.get("position", ""))
        items.append(Item("connector", 1, last_success, row["lastError"], connector=row["id"], detail=detail))

    if offsite_backup.enabled():
        row = (await connector_state.states(db, (connector_state.OFFSITE_BACKUP,)))[connector_state.OFFSITE_BACKUP]
        succeeded = _parsed(row["lastSuccess"])
        counts = row["counts"] or {}
        known = [stamp for stamp in (succeeded, _parsed(counts.get("since"))) if stamp]
        if not known or now - max(known) > BACKUP_OVERDUE:
            items.append(Item("backup", 1, succeeded, row["lastError"]))
        elif counts.get("cleanupError"):
            items.append(Item("backup", 1, None, counts["cleanupError"], detail="cleanup"))

    free = await anyio.to_thread.run_sync(_low_disk)
    if free is not None:
        items.append(Item("disk", 1, None, detail=str(free)))

    client = (await connector_state.states(db, (connector_state.CLIENT_ERRORS,)))[connector_state.CLIENT_ERRORS]
    reported = _parsed(client["lastAttempt"])
    if client["lastError"] and reported is not None and now - reported < CLIENT_ERRORS_WINDOW:
        items.append(Item("client_errors", 1, reported, client["lastError"]))
    return items


def _low_disk() -> int | None:
    """The free percent of the storage volume while it is low (module docstring), else None. A
    volume that cannot be read keeps its last answer: a failed read is no all-clear."""
    global _disk_low
    space = storage.disk_space()
    if space is None or not space[0]:
        return _disk_low
    total, free = space
    limit = DISK_LOW if _disk_low is None else DISK_GOOD
    _disk_low = free * 100 // total if free / total < limit else None
    return _disk_low


def heartbeat_items(items: list[Item]) -> list[Item]:
    """What fails the external monitor: everything but the client errors (module docstring)."""
    return [item for item in items if item.area != "client_errors"]


def _parsed(stamp: str | None) -> datetime | None:
    return datetime.fromisoformat(stamp) if stamp else None
