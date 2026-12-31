"""What programs outside this repository read from this API – a rename here breaks them silently.

They live in other repositories, so no other test here knows them. Each entry names the reader, the
route and the fields it uses. A red test means: change the reader first (or keep the old name beside
the new one), then this list. Fields nobody outside reads are free to change and do not belong here.

A visit's own document (`checklist`, `answers`, `notes`, `proposals`) passes through as the device
wrote it, so no schema here names its fields: `docs/object-visits.md` is that contract.

`incident.created`, the webhook this app sends, is in `test_webhooks.py`; the roster and the
station index have published schemas of their own.
"""

from typing import Any

import pytest

from app.api import print_relay
from app.api.stats import _attendance, _record
from app.config import settings
from app.main import app
from app.models import Incident, PrintJob
from tests.ov_support import bearer, set_config, set_key

#: (reader, method, route, fields of the 200/201 answer). `a.b` = field `b` of `a` or of its items.
READS = [
    (
        "organizer console",
        "get",
        "/api/integrations/object-visits/catalogue",
        "cartoBasemapKey objects.id objects.address objects.lat objects.lng objects.folder"
        " objects.refs.source objects.refs.id lists.ref lists.title lists.note lists.closesAt"
        " lists.scheduledOn lists.archived lists.objectIds lists.unresolved.source lists.unresolved.id"
        " lists.done.at lists.done.by lists.done.source",
    ),
    (
        "organizer console",
        "get",
        "/api/integrations/object-visits/changes",
        "nextAfter items.id items.seq items.revision items.objectId items.objectRefs items.workRef"
        " items.lifecycle items.ready items.visitedAt items.updatedAt items.by.id items.by.name items.with"
        " items.findings items.proposals items.url items.objectName items.target_kind items.location.label"
        " items.location.address items.location.lat items.location.lng",
    ),
    (
        "organizer console",
        "get",
        "/api/integrations/object-visits/{visit_id}",
        "updatedAt updatedBy.name target_kind location.label location.address location.lat location.lng",
    ),
    ("organizer console", "get", "/api/integrations/object-visits/{visit_id}/report.pdf", ""),
    ("organizer console", "get", "/api/integrations/objects/{object_id}/plans", "module title"),
    ("organizer console", "get", "/api/integrations/objects/{object_id}/plans/{module}", ""),
    ("organizer console", "put", "/api/integrations/objects/{source}/{external_id}", "objectId created"),
    ("organizer console", "put", "/api/integrations/visit-lists/{ref}", "ref objectIds unresolved"),
    ("organizer console", "delete", "/api/integrations/visit-lists/{ref}", ""),
    (
        "organizer console",
        "get",
        "/api/integrations/visit-programmes/{programme_ref}",
        "revision years routes.code routes.title routes.retired routes.objects.source routes.objects.id",
    ),
    ("organizer console", "put", "/api/integrations/visit-programmes/{programme_ref}/routes", "revision"),
    ("organizer console", "put", "/api/integrations/visit-programmes/{programme_ref}/years/{year}", "revision"),
    ("alarm server", "post", "/api/alarms/milestones", "applied"),
    ("KP Rück", "post", "/api/alarms", "incident_id created"),
    ("print agent", "get", "/api/print-agent/jobs/{job_id}/file", ""),
]

#: (sender, method, route, fields it sends).
SENDS = [
    (
        "alarm server",
        "post",
        "/api/alarms/milestones",
        "divera_id origin address_pin address groups.id groups.alarmedAt vehicles.id vehicles.ausgerueckt"
        " vehicles.vorOrt vehicles.zurueck",
    ),
    (
        "KP Rück",
        "post",
        "/api/alarms",
        "source source_id title text address lat lng type priority started_at number upstream_source upstream_id",
    ),
    (
        "organizer console",
        "put",
        "/api/integrations/visit-programmes/{programme_ref}/routes",
        "revision routes.code routes.title routes.retired routes.objects.source routes.objects.id",
    ),
    (
        "organizer console",
        "put",
        "/api/integrations/visit-programmes/{programme_ref}/years/{year}",
        "revision assignments.code assignments.scheduledOn",
    ),
    ("print agent", "post", "/api/print-agent/jobs/{job_id}/status", "status error"),
]

#: (reader, route, query parameters it depends on). FastAPI ignores an unknown one without an error.
QUERIES = [
    ("organizer console", "/api/integrations/object-visits/changes", "after limit"),
    ("organizer console", "/api/stats/incidents", "include_unconfirmed"),
]

#: The statistics export is a free object in the schema, so its fields are read off a record.
STATS_FIELDS = (
    "id title address source source_ref alarm_ref alarm_origin started_at closed_at confirmed_at report_done_at"
    " alarmiertAt kategorie is_exercise attendance gruppen fahrzeuge"
)


def _resolve(schema: dict[str, Any], components: dict[str, Any]) -> dict[str, Any]:
    """The object behind a `$ref`, a list, a nullable or a map (`additionalProperties`)."""
    while True:
        if ref := schema.get("$ref"):
            schema = components[ref.rsplit("/", 1)[-1]]
        elif "items" in schema:
            schema = schema["items"]
        elif "anyOf" in schema:
            schema = next(s for s in schema["anyOf"] if s.get("type") != "null")
        elif "properties" not in schema and isinstance(schema.get("additionalProperties"), dict):
            schema = schema["additionalProperties"]
        else:
            return schema


def _missing(schema: dict[str, Any], fields: str) -> list[str]:
    components = app.openapi()["components"]["schemas"]
    missing = []
    for path in fields.split():
        at = schema
        for name in path.split("."):
            at = _resolve(at, components).get("properties", {}).get(name)
            if at is None:
                missing.append(path)
                break
    return missing


def _operation(method: str, route: str) -> dict[str, Any]:
    operation = app.openapi()["paths"].get(route, {}).get(method)
    assert operation, f"{method.upper()} {route} is gone, and a program outside still calls it"
    return operation


@pytest.mark.parametrize(("reader", "method", "route", "fields"), READS, ids=lambda v: v if "/" in str(v) else "")
def test_the_answer_keeps_the_fields_an_outside_program_reads(reader, method, route, fields):
    responses = _operation(method, route)["responses"]
    answer = (responses.get("200") or responses["201"]).get("content", {}).get("application/json", {})
    assert not (gone := _missing(answer.get("schema", {}), fields)), f"{reader} reads {gone} from {route}"


@pytest.mark.parametrize(("sender", "method", "route", "fields"), SENDS, ids=lambda v: v if "/" in str(v) else "")
def test_the_request_keeps_the_fields_an_outside_program_sends(sender, method, route, fields):
    body = _operation(method, route)["requestBody"]["content"]["application/json"]["schema"]
    assert not (gone := _missing(body, fields)), f"{sender} sends {gone} to {route}, and nothing reads them"


@pytest.mark.parametrize(("reader", "route", "names"), QUERIES)
def test_the_route_keeps_the_query_an_outside_program_sends(reader, route, names):
    known = {p["name"] for p in _operation("get", route)["parameters"]}
    assert not (gone := set(names.split()) - known), f"{reader} sends {sorted(gone)} to {route}, and nothing reads them"


def test_the_statistics_export_keeps_the_fields_the_console_joins_on():
    _operation("get", "/api/stats/incidents")
    gone = set(STATS_FIELDS.split()) - _record(Incident(title="Brand", source="manual")).keys()
    assert not gone, f"the organizer console reads {sorted(gone)} from the statistics export"
    [person] = _attendance({"p1": {"status": "present", "displayNameSnapshot": "Muster"}})
    assert {"name", "status"} <= person.keys()


async def test_the_organizer_console_can_place_an_object_on_a_work_list(client, db_session):
    """Both bodies are free objects in the schema, so what the console sends is sent here."""
    await set_config(db_session)
    await set_key(db_session)
    api = "/api/integrations"
    place = {"name": "Schulhaus", "address": "Weg 1", "lat": 47.5, "lng": 7.5, "folder": "Weg 1 - Schulhaus"}
    put = await client.put(f"{api}/objects/console/box1", json=place, headers=bearer())
    assert put.status_code == 200, put.text
    work = {
        "title": "Kontrolle",
        "scheduledOn": "2030-05-06",
        "closesAt": "2030-05-06T23:59:59+02:00",
        "objects": [{"source": "console", "id": "box1"}],
    }
    listed = await client.put(f"{api}/visit-lists/console/6", json=work, headers=bearer())
    assert listed.status_code == 200, listed.text
    assert listed.json()["objectIds"] == [put.json()["objectId"]] and listed.json()["unresolved"] == []

    catalogue = (await client.get(f"{api}/object-visits/catalogue", headers=bearer())).json()
    [stored] = catalogue["objects"]
    assert {k: stored[k] for k in place} == place
    [stored_list] = catalogue["lists"]
    assert stored_list["title"] == "Kontrolle" and stored_list["scheduledOn"] == "2030-05-06"
    assert stored_list["closesAt"]


async def test_the_print_agent_reads_the_job_it_claims(client, db_session, monkeypatch):
    monkeypatch.setattr(print_relay, "_last_seen", None)  # a claim sets it for the whole process
    monkeypatch.setattr(settings, "print_agent_secret", "print-agent-secret-0123456789ab")
    incident = Incident(title="Brand", source="manual")
    db_session.add(incident)
    await db_session.flush()
    db_session.add(PrintJob(incident_id=incident.id, kind="report", filename="r.pdf", pdf=b"%PDF", color=True))
    await db_session.commit()
    r = await client.post("/api/print-agent/claim", headers={"X-Print-Agent-Secret": "print-agent-secret-0123456789ab"})
    assert r.status_code == 200, r.text
    job = r.json()
    assert job["id"] and (job["kind"], job["filename"], job["color"]) == ("report", "r.pdf", True)


async def test_the_print_agent_recognises_a_relay_that_is_switched_off(client, monkeypatch):
    """The agent waits on this 403 and stops for good on any other, so the sentence is contract."""
    monkeypatch.setattr(settings, "print_agent_secret", "")
    r = await client.post("/api/print-agent/claim", headers={"X-Print-Agent-Secret": "any"})
    assert r.status_code == 403 and r.json()["detail"].startswith("Druck-Relay deaktiviert")
