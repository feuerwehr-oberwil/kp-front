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
  error after ``ARCHIVE_STUCK_ATTEMPTS`` tries (from there it retries only every 6 h), or
  ``pending`` and untouched for ``ARCHIVE_STUCK_AFTER`` (no credentials: the worker claims
  nothing). Only for an Einsatz that still owes its filing – reopened or made an Übung, it
  owes nothing (incident_archive · is_filed).
* **Drucken** – print jobs ``failed`` in the last ``PRINT_WINDOW``.
* **Verbindungen** – a configured connector or webhook receiver whose last attempt failed and that
  has not worked for ``CONNECTOR_GRACE`` (the same rows the System tab's table shows). The print
  agent's «offline» is left out: the station PC is often off.
* **App-Fehler** – the last client error a device reported (``connector_state.CLIENT_ERRORS``),
  for ``CLIENT_ERRORS_WINDOW``. The card shows it; the heartbeat does NOT – the report endpoint
  takes no login, so anybody could turn the monitor red with it, and a render glitch on one
  phone is no station outage.

The monitor's mail leaves the station (``Item.line``): it names the area, count and time only.
The error text stays on the card – an Ablage error can carry an Einsatz's SharePoint path.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from . import connector_state
from .models import Incident, IncidentArchiveDelivery, PrintJob

#: A pending delivery that failed this often is in its 6-hour backoff (incident_archive · backoff).
ARCHIVE_STUCK_ATTEMPTS = 5
#: A pending delivery nobody touched this long is not being worked on.
ARCHIVE_STUCK_AFTER = timedelta(hours=6)
#: A failing connector that worked less than this long ago is a blip, not yet a person's job.
CONNECTOR_GRACE = timedelta(minutes=30)
PRINT_WINDOW = timedelta(hours=24)
CLIENT_ERRORS_WINDOW = timedelta(hours=24)

Area = Literal["archive", "print", "connector", "client_errors"]


@dataclass(frozen=True)
class Item:
    """One row of the list. `since`: the oldest affected Einsatz (archive), the first failed job
    (print), the last success (connector – null if it never worked), the last report (client
    errors). `connector` is the `/api/system` connector id; `detail` a webhook's host, or an
    unreadable webhook address's 1-based position."""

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
        """One plain line for the monitor's alert mail (an operator reads it, not a member). Only a
        connector's error rides along: it is already an operator line (connector_state ·
        safe_error); the others can carry Einsatz data (module docstring)."""
        what = {
            "archive": f"Einsatz-Ablage: {self.count} Einsatz/Einsätze nicht abgelegt",
            "print": f"Drucken: {self.count} Auftrag/Aufträge fehlgeschlagen",
            "connector": f"Verbindung {self.connector}{f' ({self.detail})' if self.detail else ''}: fehlgeschlagen",
            "client_errors": "App-Fehler auf einem Gerät",
        }[self.area]
        since = f" seit {self.since:%Y-%m-%d %H:%M} UTC" if self.since else ""
        error = f" – {self.error}" if self.error and self.area == "connector" else ""
        return what + since + error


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
        if not row["configured"] or row["state"] != "offline" or row["id"] == "print_relay":
            continue
        last_success = _parsed(row["lastSuccess"])
        if last_success is not None and now - last_success < CONNECTOR_GRACE:
            continue
        detail = row["detail"] if row["id"] != "outbound_webhook_unreadable" else str(row.get("position", ""))
        items.append(Item("connector", 1, last_success, row["lastError"], connector=row["id"], detail=detail))

    client = (await connector_state.states(db, (connector_state.CLIENT_ERRORS,)))[connector_state.CLIENT_ERRORS]
    reported = _parsed(client["lastAttempt"])
    if client["lastError"] and reported is not None and now - reported < CLIENT_ERRORS_WINDOW:
        items.append(Item("client_errors", 1, reported, client["lastError"]))
    return items


def heartbeat_items(items: list[Item]) -> list[Item]:
    """What fails the external monitor: everything but the client errors (module docstring)."""
    return [item for item in items if item.area != "client_errors"]


def _parsed(stamp: str | None) -> datetime | None:
    return datetime.fromisoformat(stamp) if stamp else None
