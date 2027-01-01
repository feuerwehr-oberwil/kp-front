"""Incident view links (/api/incident-link/*, auth/incident_link.py) — the containment test.

An alerting system mints a signed link, a responder taps it on a personal phone and gets a
logged-out, read-only session bound to exactly one Einsatz. What that session may reach is an
allowlist, not a blocklist, so this file's job is mostly to prove the *negative*.

Contract under test:
- fail-closed: no `incident_link_key` on the deployment row → the exchange answers 403;
- every rejected token (bad signature, expired, wrong `type`, missing `src`/`ref`) → 401 with
  one message; unknown / archived / closed incident → 404 with one message (no probing);
- the exchange returns the incident id and sets the `link_session` cookie, and `/api/auth/me`
  then reports a `viewer` that is `link_scoped` to that incident;
- containment: the explicitly-excluded routes (PDFs, printer, push, geocode, overpass, media
  side-effect GETs, diag) are refused, and — the test that has to survive the next three years
  of route additions — *every* route/method pair not in `LINK_ALLOWED` is refused;
- the allowlisted reads do work, but only for the token's own incident, and only while that
  incident is running: closing it revokes the session on the next request;
- a real login is never narrowed by a stale link cookie;
- the admin trio (`GET/POST/DELETE …/secret`) needs an ADMIN_SECRET session, and rotating the
  key kills every link already sent out.

Route enumeration goes through `app.openapi()`, not `app.routes`: since FastAPI 0.137
`include_router` keeps sub-routers behind `_IncludedRouter` wrappers, so `app.routes` yields
three `APIRoute`s and nothing else. The OpenAPI paths are the mounted templates and are
byte-identical to the `LINK_ALLOWED` entries. The SPA fallback is `include_in_schema=False`
and is handled explicitly wherever that matters.
"""

import asyncio
import re
import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app import storage
from app.auth.cookies import ACCESS_COOKIE
from app.auth.incident_link import ATEMSCHUTZ_LINK_ALLOWED, HANDOVER_ALLOWED, LINK_ALLOWED, LINK_COOKIE, LINK_TOKEN_TYPE
from app.models import DeploymentConfig, Incident, IncidentEvent, Media
from app.schemas import ConfigIntegrations

MINT_KEY = "link-mint-key-0123456789-at-least-32-bytes"  # gitleaks:allow
SRC, REF = "divera", "alarm-4711"

#: The SPA shell. On the allowlist, but never in the OpenAPI spec (include_in_schema=False).
SPA_FALLBACK = ("GET", "/{full_path:path}")

#: The two "one answer, no probing" strings. Pinned so a future edit that starts
#: distinguishing «kenne ich nicht» from «gibt es, aber nicht für dich» fails here.
INVALID_TOKEN_DETAIL = "Einsatz-Link ungültig oder abgelaufen"
NOT_AVAILABLE_DETAIL = "Einsatz nicht (mehr) verfügbar"
DENIED_DETAIL = "Für diesen Einsatz-Link nicht freigegeben"

#: The one 403 the app has to recognise rather than merely display — «die Station hat keinen
#: Link-Schlüssel», which is the only refusal «In der Verwaltung einrichten» is an answer to.
NO_KEY_CODE = "link_key_missing"
NO_KEY_DETAIL = "Einsatz-Links deaktiviert (kein Link-Schlüssel gesetzt)"

#: What a PAGE says it is asking with (auth/incident_link · LINK_MODE_HEADER). The SPA sends
#: one of these on every request; a bare cookie jar no longer decides. Sending neither is the
#: subresource case (media in an <img>, the service worker) and keeps the original rule.
BARE_SITE = {"X-Incident-Link": "off"}  # the ordinary app / the login screen / /admin
LINK_PAGE = {"X-Incident-Link": "use"}  # /l/a… — the handed-over board answers for itself


# --- fixtures ---------------------------------------------------------------------------


async def _config_row(db) -> DeploymentConfig:
    row = (await db.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
    if row is None:
        row = DeploymentConfig(id=1, config_json=None)
        db.add(row)
    return row


@pytest.fixture
async def link_key(db_session):
    """The station's minting key, shared with the alerting system."""
    row = await _config_row(db_session)
    row.incident_link_key = MINT_KEY
    await db_session.commit()
    return MINT_KEY


def _incident(**kw) -> Incident:
    base = {"title": "Brand Hauptstrasse 4", "source": SRC, "source_ref": REF, "status": "offen"}
    return Incident(**{**base, **kw})


@pytest.fixture
async def incident(db_session):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    await db_session.refresh(inc)
    return inc


def _mint(key: str = MINT_KEY, *, ttl: timedelta = timedelta(hours=2), **overrides) -> str:
    """A token the way the alerting system mints it — offline, HS256, no call to us."""
    claims: dict = {
        "type": LINK_TOKEN_TYPE,
        "src": SRC,
        "ref": REF,
        "exp": datetime.now(UTC) + ttl,
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not ...}
    return jwt.encode(claims, key, algorithm="HS256")


async def _open_link(client, token: str | None = None) -> str:
    """Redeem a link token; returns the incident id and leaves the cookie in the jar."""
    r = await client.post("/api/incident-link/session", json={"token": token or _mint()})
    assert r.status_code == 200, r.text
    return r.json()["incident_id"]


def _forget_link(client) -> None:
    """Drop the link cookie — a link session cannot reach the admin surface, so tests that
    switch hats have to take the responder's phone out of their hand first."""
    client.cookies.delete(LINK_COOKIE)


# --- the exchange -----------------------------------------------------------------------


async def test_exchange_fails_closed_without_key(client, incident):
    """No minting key on the deployment row → the whole link surface is off."""
    r = await client.post("/api/incident-link/session", json={"token": _mint()})
    assert r.status_code == 403
    assert LINK_COOKIE not in r.cookies


@pytest.mark.parametrize(
    "token_kwargs, key",
    [
        pytest.param({}, "a-different-key-entirely-with-32-bytes", id="bad-signature"),
        pytest.param({"ttl": timedelta(minutes=-5)}, MINT_KEY, id="expired"),
        pytest.param({"type": "access"}, MINT_KEY, id="wrong-type-claim"),
        pytest.param({"src": ...}, MINT_KEY, id="missing-src"),
        pytest.param({"ref": ...}, MINT_KEY, id="missing-ref"),
        pytest.param({"src": ""}, MINT_KEY, id="empty-src"),
    ],
)
async def test_exchange_rejects_bad_tokens_identically(client, link_key, incident, token_kwargs, key):
    """Every rejected token is «this link doesn't work» — telling them apart helps a forger."""
    r = await client.post("/api/incident-link/session", json={"token": _mint(key, **token_kwargs)})
    assert r.status_code == 401, r.text
    assert r.json()["detail"] == INVALID_TOKEN_DETAIL
    assert LINK_COOKIE not in r.cookies


async def test_exchange_hides_unknown_archived_and_closed_alike(client, link_key, db_session):
    """Unknown, archived and closed must be indistinguishable — otherwise a link holder can
    enumerate the station's Einsätze by watching which refusal comes back."""
    archived = _incident(title="Archiviert", source_ref="alarm-arch", is_archived=True)
    closed_status = _incident(title="Geschlossen", source_ref="alarm-closed", status="geschlossen")
    db_session.add_all([archived, closed_status])
    await db_session.commit()

    answers = []
    for ref in ("alarm-does-not-exist", "alarm-arch", "alarm-closed"):
        r = await client.post("/api/incident-link/session", json={"token": _mint(ref=ref)})
        answers.append((r.status_code, r.json()["detail"]))
        assert LINK_COOKIE not in r.cookies

    assert answers == [(404, NOT_AVAILABLE_DETAIL)] * 3, answers


async def test_a_reactivated_einsatz_opens_a_link_again(client, link_key, db_session):
    """An Einsatz archived once and then REACTIVATED is running again — the operator said so.

    Reactivating keeps `closed_at` (the first Einsatzende, so later journal rows read as
    Nachträge), and reading that timestamp as a liveness flag left such an Einsatz permanently
    unreachable by link. Found in production 2026-08-05. `is_archived` is the state.
    """
    inc = _incident(title="Wieder eröffnet", source_ref="alarm-reopened", closed_at=datetime.now(UTC))
    db_session.add(inc)
    await db_session.commit()

    r = await client.post("/api/incident-link/session", json={"token": _mint(ref="alarm-reopened")})
    assert r.status_code == 200, r.text


async def test_exchange_opens_a_session(client, link_key, incident):
    r = await client.post("/api/incident-link/session", json={"token": _mint()})
    assert r.status_code == 200, r.text
    assert r.json() == {"incident_id": str(incident.id)}
    assert r.cookies.get(LINK_COOKIE)


# --- the exchange opens a still-pooled alarm ---------------------------------------------
# The bug this closes, verified in production 2026-08-02: an alarm landed in the pool and the
# incident only came into being when an editor took it on a tablet. Until then every responder
# holding the link — the people furthest from the Magazin, who need it most — got «Einsatz
# nicht (mehr) verfügbar». The exchange now opens the alarm it names.

DIVERA_REF = 4711


@pytest.fixture
async def pooled_alarm(db_session):
    """A Divera alarm sitting in the pool, with no incident of its own yet."""
    from app.models import DiveraEmergency

    em = DiveraEmergency(divera_id=DIVERA_REF, title="Brand Dachstock", address="Teststrasse 2")
    db_session.add(em)
    await db_session.commit()
    await db_session.refresh(em)
    return em


def _mint_divera(**overrides) -> str:
    return _mint(src="divera", ref=DIVERA_REF, **overrides)


async def _incidents(db) -> list[Incident]:
    return list((await db.execute(select(Incident))).scalars())


async def test_exchange_opens_a_pooled_alarm(client, link_key, pooled_alarm, db_session):
    """One tap, one incident — carrying the alarm's own data, and marked auto-opened."""
    r = await client.post("/api/incident-link/session", json={"token": _mint_divera()})
    assert r.status_code == 200, r.text

    rows = await _incidents(db_session)
    assert len(rows) == 1
    inc = rows[0]
    assert r.json() == {"incident_id": str(inc.id)}
    assert (inc.source, inc.source_ref) == ("divera", str(DIVERA_REF))
    assert inc.title == "Brand Dachstock"
    assert inc.auto_opened is True
    # …and the pool row knows where the alarm went, so milestones follow it
    await db_session.refresh(pooled_alarm)
    assert pooled_alarm.is_taken is True
    assert pooled_alarm.taken_incident_id == inc.id
    _forget_link(client)


async def test_a_second_exchange_does_not_open_a_second_incident(client, link_key, pooled_alarm, db_session):
    """Twenty responders tap the same link. The alerting system sends one alarm, so the
    station gets one Einsatz — every tap after the first resolves to it."""
    first = await _open_link(client, _mint_divera())
    for _ in range(3):
        assert await _open_link(client, _mint_divera()) == first

    rows = await _incidents(db_session)
    assert len(rows) == 1 and str(rows[0].id) == first
    _forget_link(client)


async def test_the_opened_incident_stays_unconfirmed(client, link_key, pooled_alarm, db_session):
    """A link opening an Einsatz must not make it a counted one. The responder is a viewer,
    the latch is editor-only, and the stats export drops what the latch never stamped —
    otherwise a link tapped for a turnout that never happened lands in the canton's figures."""
    await _open_link(client, _mint_divera())
    assert (await client.get(f"/api/incidents/{(await _incidents(db_session))[0].id}")).status_code == 200

    inc = (await _incidents(db_session))[0]
    await db_session.refresh(inc)
    assert inc.editor_opened_at is None
    _forget_link(client)


async def test_an_attached_alarm_resolves_to_the_einsatz_that_absorbed_it(client, link_key, db_session, incident):
    """Split dispatch: the EL attached the Nachalarm to the running Einsatz, so the Nachalarm's
    own (src, ref) names no incident at all — only the pool row knows where it went. Sending
    that responder to a dead end is the same bug wearing a different hat."""
    from app.models import DiveraEmergency

    em = DiveraEmergency(divera_id=DIVERA_REF, title="Nachalarm", is_taken=True, taken_incident_id=incident.id)
    db_session.add(em)
    await db_session.commit()

    r = await client.post("/api/incident-link/session", json={"token": _mint_divera()})
    assert r.status_code == 200, r.text
    assert r.json() == {"incident_id": str(incident.id)}
    assert len(await _incidents(db_session)) == 1  # nothing new was created
    _forget_link(client)


async def test_an_archived_pool_alarm_is_not_opened(client, link_key, db_session):
    """An alarm the station threw out of the pool is not a live dispatch — the same 404 as
    anything else the app doesn't know, so a link still can't probe."""
    from app.models import DiveraEmergency

    db_session.add(DiveraEmergency(divera_id=DIVERA_REF, title="Fehlalarm", is_archived=True))
    await db_session.commit()

    r = await client.post("/api/incident-link/session", json={"token": _mint_divera()})
    assert r.status_code == 404
    assert r.json()["detail"] == NOT_AVAILABLE_DETAIL
    assert await _incidents(db_session) == []


async def test_an_unknown_alarm_still_answers_the_one_404(client, link_key, db_session):
    """No incident, no pool row: indistinguishable from archived and from closed."""
    r = await client.post("/api/incident-link/session", json={"token": _mint(src="divera", ref=999999)})
    assert r.status_code == 404
    assert r.json()["detail"] == NOT_AVAILABLE_DETAIL
    assert await _incidents(db_session) == []


async def test_me_reports_a_link_scoped_viewer(client, link_key, incident):
    """The client needs to know it is link-scoped so it can hide what would 403."""
    await _open_link(client)
    r = await client.get("/api/auth/me")
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["role"] == "viewer"
    assert me["link_scoped"] is True
    assert me["link_incident_id"] == str(incident.id)


# --- containment ------------------------------------------------------------------------


async def test_the_bare_site_ignores_a_link_cookie(client, link_key, incident, db_session):
    """A link is the literal page and nothing more (02.09.). The ordinary app says so on every
    request (`LINK_MODE_HEADER` = "off"), so the phone that tapped an alert this morning is
    simply logged out at `/` — the ordinary 401 that leads to the login screen, not a viewer
    session it never asked for, and not the 403 dead end a link cookie used to leave behind
    once its Einsatz had closed."""
    await _open_link(client)
    assert (await client.get("/api/auth/me")).status_code == 200  # …on the link page itself
    assert (await client.get("/api/auth/me", headers=BARE_SITE)).status_code == 401

    incident.status = "geschlossen"
    incident.closed_at = datetime.now(UTC)
    await db_session.commit()
    assert (await client.get("/api/auth/me", headers=BARE_SITE)).status_code == 401
    assert (await client.get("/api/auth/roster", headers=BARE_SITE)).status_code == 200


async def test_a_link_page_cannot_sign_this_device_out(client, link_key, incident, editor):
    """The other half of «just the literal page»: opening a link must not change what this
    device is logged in as. Logout is off the allowlist, so even a stray call from a link page
    cannot reach the device's own cookies."""
    await _login_editor(client, editor)
    await _open_link(client)  # both cookies in the jar

    r = await client.post("/api/auth/logout", headers=LINK_PAGE)
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL
    assert client.cookies.get(ACCESS_COOKIE)
    # …and the account is untouched on the bare site.
    r = await client.get("/api/auth/me", headers=BARE_SITE)
    assert r.status_code == 200, r.text
    assert r.json()["role"] == "editor"


async def test_a_use_page_with_no_live_link_is_nobody(client, link_key, incident, editor):
    """The failure «use» must never have. A page that says it IS the link and has no live link
    session falls through to nothing — NOT to whatever login the device holds.

    That fall-through would have been the whole feature inverted: the handed-over Atemschutz
    board, once its 12 h session lapsed, would quietly become the phone owner's full account —
    no allowlist, no incident scope, writes stamped with their user_id, and revoking the link
    changing nothing. The link app recovers from the 401 by re-exchanging the token still
    standing in its own address bar (src/link/LinkApp · LinkSession → reload).
    """
    await _login_editor(client, editor)

    # never opened on this page
    assert (await client.get("/api/auth/me", headers=LINK_PAGE)).status_code == 401
    # …and a DEAD one is no better than none — including on the reads that go through
    # `get_user_or_admin`, which must not answer as the login either.
    await _open_link(client)
    assert (await client.get("/api/auth/me", headers=LINK_PAGE)).status_code == 200
    assert (await client.get("/api/personnel", headers=LINK_PAGE)).status_code == 200
    client.cookies.set(LINK_COOKIE, "no-longer-a-token")
    assert (await client.get("/api/auth/me", headers=LINK_PAGE)).status_code == 401
    assert (await client.get("/api/personnel", headers=LINK_PAGE)).status_code == 401

    # …and through all of it the device's own login is untouched.
    assert (await client.get("/api/auth/me", headers=BARE_SITE)).json()["role"] == "editor"


async def test_abmelden_sheds_the_link_session_too(client, link_key, incident, editor):
    """The one direction that stays coupled, and deliberately: «Abmelden» means «I am done on
    this device», so it drops the link cookie along with the login.

    Not because the app reads that cookie — it says "off" and never does — but because the
    requests the browser makes with NO header of ours (a typed address, an `<img>`, the service
    worker) keep answering as the link guest for the rest of the 12 h TTL. On the shared tablet
    that is the whole point of signing out.
    """
    await _login_editor(client, editor)
    await _open_link(client)
    assert client.cookies.get(LINK_COOKIE)

    r = await client.post("/api/auth/logout", headers=BARE_SITE)
    assert r.status_code == 200, r.text
    assert not client.cookies.get(LINK_COOKIE)
    assert not client.cookies.get(ACCESS_COOKIE)
    # a headerless request — the subresource case — is now nobody, not the link's viewer
    assert (await client.get("/api/auth/me")).status_code == 401


async def test_explicitly_excluded_routes_are_refused(client, link_key, incident):
    """The named exclusions from auth/incident_link.py: documents carrying names, the station
    printer, another person's print job, push rows, billable outbound calls, and the GETs that
    are really writes. 403 specifically — «not 200» would pass on an unrelated breakage."""
    await _open_link(client)
    inc, media, job = incident.id, uuid.uuid4(), uuid.uuid4()
    excluded = [
        ("POST", f"/api/incidents/{inc}/report/pdf"),
        ("POST", f"/api/incidents/{inc}/zeitplan/pdf"),
        ("POST", f"/api/incidents/{inc}/tafel/pdf"),
        ("POST", f"/api/incidents/{inc}/handover/pdf"),
        ("POST", f"/api/incidents/{inc}/report/print"),
        ("POST", f"/api/incidents/{inc}/zeitplan/print"),
        ("DELETE", f"/api/print-jobs/{job}"),
        ("POST", "/api/push/subscriptions"),
        ("GET", "/api/geocode/search?q=Hauptstrasse"),
        ("POST", "/api/overpass/buildings"),
        ("GET", f"/api/media/{media}/peaks"),
        ("GET", f"/api/media/{media}/transcription"),
        # A link is handed to people outside the Wehr; the station's own crash traces are
        # internal diagnostics even after the scrubber has been over them.
        ("GET", "/api/diag/export"),
    ]
    for method, url in excluded:
        r = await client.request(method, url)
        assert r.status_code == 403, f"{method} {url} answered {r.status_code}: {r.text[:200]}"
        assert r.json()["detail"] == DENIED_DETAIL, f"{method} {url}"


def _openapi_pairs() -> set[tuple[str, str]]:
    """Route templates exactly as ``_effective_path`` builds them at request time.

    NOT the OpenAPI paths, which is what this helper used to return. OpenAPI renders a
    converter away — ``/file/{key:path}`` is published as ``/file/{key}`` — so an allowlist
    entry written in the OpenAPI form matched the schema while matching no route at runtime.
    That is exactly how ``("GET", "/api/branding/file/{key}")`` sat on the list looking
    enforced while link sessions were refused the logo, and the integrity test below could
    not see it: it was comparing the list against the same converter-stripped rendering that
    produced the mistake.

    Every API router is mounted with ``prefix=settings.api_prefix``; only ``/health`` and
    ``/ready`` sit at the root. FastAPI 0.137 leaves an ``_IncludedRouter`` in ``app.routes``
    rather than flattening, so the templates come from its ``original_router``.
    """
    from fastapi.routing import APIRoute

    from app.config import settings
    from app.main import app

    pairs: set[tuple[str, str]] = set()

    def add(route: object, base: str) -> None:
        if not isinstance(route, APIRoute) or not route.include_in_schema:
            return
        for method in (route.methods or set()) - {"HEAD", "OPTIONS"}:
            pairs.add((method.upper(), f"{base}{route.path}"))

    for r in app.routes:
        inner = getattr(r, "original_router", None)
        if inner is not None:
            for sub in inner.routes:
                add(sub, settings.api_prefix)
        else:
            add(r, "")
    return pairs


async def test_allowlist_entries_all_name_a_real_route():
    """Integrity of the list itself: a typo'd or renamed entry enforces nothing and reads like
    it does. The SPA fallback is allowlisted but `include_in_schema=False`, so it is exempt.

    Compared against the *route templates*, converters included — see `_openapi_pairs`.
    """
    mounted = _openapi_pairs()
    stale = LINK_ALLOWED - mounted - {SPA_FALLBACK}
    assert stale == set(), f"LINK_ALLOWED entries matching no mounted route: {sorted(stale)}"
    stale_atemschutz = ATEMSCHUTZ_LINK_ALLOWED - mounted
    assert stale_atemschutz == set(), f"ATEMSCHUTZ_LINK_ALLOWED entries matching no route: {sorted(stale_atemschutz)}"
    assert not HANDOVER_ALLOWED - mounted


#: Values for every path param in the mounted routes. `incident_id` is deliberately the link's
#: OWN incident, so a refusal can only come from the allowlist — never from the scope check.
_PARAM_VALUES = {
    "change_id": "settings-1",
    "key_id": "00000000-0000-4000-8000-0000000000aa",
    "dataset_id": "hydranten",
    "entry_id": "1",
    "divera_id": "12345",
    "index": "0",
    # an admin plan-alignment row (app/api/plan_alignments) — a link session must be refused it
    "item_id": "1",
    "job_id": "00000000-0000-0000-0000-00000000000b",
    "key": "logo.png",
    "media_id": "00000000-0000-0000-0000-00000000000a",
    "photo_id": "00000000-0000-0000-0000-00000000000a",
    "module": "grundriss",
    # an integration-credential slot (app/api/credentials) — a link session must be refused it
    "name": "divera_access_key",
    "object_id": "obj-1",
    "person_id": "1",
    "slot": "logo",
    "user_id": "00000000-0000-0000-0000-000000000001",
    # Objektbesuche (api/object_visits, api/integrations, api/object_visits_admin) — station
    # business, never an Einsatz's: a link session is refused every one of them
    "visit_id": "ov1759473240123-0kf9",
    "att_id": "ova1759473250456-1a2b",
    "revision": "1",
    "destination_id": "sharepoint-fu",
    "source": "fwo",
    "external_id": "a/b",
    "ref": "fwo-admin:fu-2026/B4",
    # A programme is one path segment; a published list's ref above contains a slash.
    "programme_ref": "fwo-admin:fu",
    "year": "2027",
    # a vehicle's tool list with its photos (app/api/reference) — an admin's to delete
    "vehicle": "rw",
}


async def test_every_route_not_on_the_allowlist_is_refused(client, link_key, incident):
    """The systemic one. Walk every mounted route/method pair, and assert a link session is
    refused everything `LINK_ALLOWED` doesn't name — so a route added next year is
    default-denied without anyone having to remember this file exists.
    """
    await _open_link(client)
    values = {**_PARAM_VALUES, "incident_id": str(incident.id)}

    exercised: list[tuple[str, str]] = []
    skipped: list[tuple[str, str]] = []
    offenders: list[str] = []

    for method, path in sorted(_openapi_pairs() - LINK_ALLOWED, key=lambda p: (p[1], p[0])):
        params = re.findall(r"{([^}:]+)[^}]*}", path)
        if any(p not in values for p in params):
            skipped.append((method, path))  # no plausible URL for this param — say so, loudly
            continue
        url = re.sub(r"{([^}:]+)[^}]*}", lambda m: values[m.group(1)], path)
        r = await client.request(method, url)
        exercised.append((method, path))
        if r.status_code != 403 or r.json().get("detail") != DENIED_DETAIL:
            offenders.append(f"{method} {path} → {r.status_code} {r.text[:120]}")

    assert not offenders, "reachable with a link session:\n" + "\n".join(offenders)
    # A systemic test that silently exercises nothing is worse than no test at all.
    assert len(exercised) >= 90, f"only {len(exercised)} routes exercised; skipped {sorted(skipped)}"
    assert not skipped, f"could not synthesise a URL for {sorted(skipped)} — add them to _PARAM_VALUES"


async def test_allowlisted_reads_work(client, link_key, incident):
    """The other half of the contract: the link has to be worth tapping. These are the reads
    the Lage map is unusable without."""
    inc = incident.id
    await _open_link(client)
    for url in [
        f"/api/incidents/{inc}",
        f"/api/incidents/{inc}/workspace",
        f"/api/incidents/{inc}/journal",
        "/api/reference",
        "/api/personnel",
    ]:
        r = await client.get(url)
        assert r.status_code == 200, f"GET {url} answered {r.status_code}: {r.text[:200]}"


# --- the one write, and the read it does NOT come with -----------------------------------


async def test_link_may_report_its_own_position(client, link_key, incident, db_session):
    """The single write on the allowlist: a responder who opted in on their own phone tells
    the command post where they are (see «THE ONE WRITE» in auth/incident_link.py)."""
    from app.models import Personnel

    person = Personnel(display_name="Meier Hans", is_active=True)
    db_session.add(person)
    await db_session.commit()
    await db_session.refresh(person)

    await _open_link(client)
    body = {
        "person_id": str(person.id),
        "display_name": "Meier Hans",
        "device_id": "dev-aaaaaaaaaaaa",
        "lat": 47.5163,
        "lng": 7.5617,
        "ts": datetime.now(UTC).isoformat(),
    }
    r = await client.post(f"/api/incidents/{incident.id}/positions", json=body)
    assert r.status_code == 204, r.text

    r = await client.request("DELETE", f"/api/incidents/{incident.id}/positions/{person.id}?device=dev-aaaaaaaaaaaa")
    assert r.status_code == 204, r.text


async def test_link_cannot_read_anybody_positions(client, link_key, incident):
    """The asymmetry IS the privacy model: whoever tapped the alarm link may send their own
    position and may read nobody's. That picture belongs to the command post.

    (The systemic walk above already refuses this route as a not-on-the-list one; this test
    exists so the reason is written down next to the behaviour, and so deliberately adding
    the GET to `LINK_ALLOWED` fails loudly rather than quietly widening the feature.)
    """
    await _open_link(client)
    r = await client.get(f"/api/incidents/{incident.id}/positions")
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL


async def test_closing_the_einsatz_stops_a_link_reporting(client, link_key, incident, db_session):
    """Sharing was promised to last exactly as long as the Einsatz."""
    await _open_link(client)
    incident.status = "geschlossen"
    incident.closed_at = datetime.now(UTC)
    await db_session.commit()

    r = await client.post(
        f"/api/incidents/{incident.id}/positions",
        json={
            "person_id": str(uuid.uuid4()),
            "display_name": "Meier Hans",
            "device_id": "dev-aaaaaaaaaaaa",
            "lat": 47.5,
            "lng": 7.5,
            "ts": datetime.now(UTC).isoformat(),
        },
    )
    # still refused — and, on the Einsatz's own route, refused as CLOSED (D1, 25.09.2026)
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "incident_closed"


async def test_link_cannot_report_into_another_incident(client, link_key, incident, db_session):
    """The scope check covers the write too — a link to A must not put a dot on B's map."""
    other = _incident(title="Anderer Einsatz", source_ref="alarm-other-pos")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)

    await _open_link(client)
    r = await client.post(
        f"/api/incidents/{other.id}/positions",
        json={
            "person_id": str(uuid.uuid4()),
            "display_name": "Meier Hans",
            "device_id": "dev-aaaaaaaaaaaa",
            "lat": 47.5,
            "lng": 7.5,
            "ts": datetime.now(UTC).isoformat(),
        },
    )
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL


async def test_link_cannot_read_another_incident(client, link_key, incident, db_session):
    """Being on the allowlist is not enough — a link to A must not read B."""
    other = _incident(title="Anderer Einsatz", source_ref="alarm-other")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)

    await _open_link(client)
    for url in (f"/api/incidents/{other.id}", f"/api/incidents/{other.id}/journal"):
        r = await client.get(url)
        assert r.status_code == 403, f"GET {url} answered {r.status_code}: {r.text[:200]}"
        assert r.json()["detail"] == DENIED_DETAIL


async def test_an_einsatz_marked_in_arbeit_keeps_its_link(client, link_key, incident, db_session):
    """«In Arbeit» means somebody is working the Einsatz — the responders holding its link are
    exactly who should still reach it. Treating only "offen" as running revoked every link the
    moment an editor marked it as being worked on."""
    await _open_link(client)
    incident.status = "in_arbeit"
    await db_session.commit()

    r = await client.get(f"/api/incidents/{incident.id}/journal")
    assert r.status_code == 200, r.text


async def test_closing_the_incident_revokes_a_live_link(client, link_key, incident, db_session):
    """«The link works until the Einsatz is closed» — checked per request, not once at
    exchange, or closing an Einsatz would do nothing for the rest of the cookie's 12 hours."""
    await _open_link(client)
    r = await client.get(f"/api/incidents/{incident.id}/journal")
    assert r.status_code == 200, r.text  # precondition: the same session worked a moment ago

    incident.status = "geschlossen"
    incident.closed_at = datetime.now(UTC)
    await db_session.commit()

    r = await client.get(f"/api/incidents/{incident.id}/journal")
    # dead — and it says why, so the page can freeze instead of retrying into a wall (D1)
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "incident_closed"
    assert r.headers["X-Incident-Open"] == "0"


async def test_a_real_login_is_not_narrowed_by_a_stale_link_cookie(client, link_key, incident, editor):
    """A responder who tapped the link and then logged in on the same phone is a real user.
    The link cookie must not clamp what their account can do."""
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert r.status_code == 200, r.text
    await _open_link(client)  # both cookies in the jar now
    assert client.cookies.get(ACCESS_COOKIE) and client.cookies.get(LINK_COOKIE)

    # A non-allowlisted route: reachable for the editor, 403 for a bare link session.
    r = await client.post(f"/api/incidents/{incident.id}/report/pdf")
    assert r.status_code != 403, r.text[:200]


# --- admin: the minting key -------------------------------------------------------------


async def test_admin_endpoints_require_admin(client, link_key):
    assert (await client.get("/api/incident-link/secret")).status_code in (401, 403)
    assert (await client.post("/api/incident-link/secret/rotate")).status_code in (401, 403)
    assert (await client.delete("/api/incident-link/secret")).status_code in (401, 403)


async def test_admin_rotate_invalidates_links_already_sent_out(client, admin_login, link_key, incident):
    """Rotating is the revocation mechanism: every URL the alerting system already put into an
    alarm stops working the moment the new key is minted."""
    old_token = _mint()
    assert (await client.post("/api/incident-link/session", json={"token": old_token})).status_code == 200
    _forget_link(client)

    await admin_login(client)
    r = await client.get("/api/incident-link/secret")
    assert r.status_code == 200 and r.json() == {"configured": True, "token": MINT_KEY}

    r = await client.post("/api/incident-link/secret/rotate")
    assert r.status_code == 200, r.text
    new_key = r.json()["token"]
    assert r.json()["configured"] is True
    assert new_key and new_key != MINT_KEY

    r = await client.post("/api/incident-link/session", json={"token": old_token})
    assert r.status_code == 401, r.text
    assert r.json()["detail"] == INVALID_TOKEN_DETAIL

    assert (await client.post("/api/incident-link/session", json={"token": _mint(new_key)})).status_code == 200
    _forget_link(client)

    r = await client.delete("/api/incident-link/secret")
    assert r.status_code == 200 and r.json() == {"configured": False}
    r = await client.post("/api/incident-link/session", json={"token": _mint(new_key)})
    assert r.status_code == 403  # fail-closed again


async def test_a_link_works_on_a_browser_that_also_has_an_admin_session(client, admin_login, link_key, incident):
    """The operator's own browser. They unlock /admin to set the key up, then tap a link to
    see what a responder sees — on the same browser, so both cookies are present.

    Two things have to hold at once, and they pull in opposite directions. The link must
    still resolve an identity: an admin cookie authorises the admin surface but resolves to
    NO user, so treating it as a session leaves the link holder with nothing and every read
    401s. And the admin surface must stay reachable: gating it behind the link's allowlist
    would lock the operator out of /admin — including the key rotation that is their remedy
    if a link goes somewhere it shouldn't."""
    await admin_login(client)
    assert (await client.post("/api/incident-link/session", json={"token": _mint()})).status_code == 200

    # the link still reads, with the admin cookie sitting alongside it
    me = await client.get("/api/auth/me")
    assert me.status_code == 200, me.text
    assert me.json()["link_scoped"] is True
    assert (await client.get(f"/api/incidents/{incident.id}")).status_code == 200

    # …and /admin is not narrowed by the link cookie
    assert (await client.get("/api/incident-link/secret")).status_code == 200
    assert (await client.get("/api/personnel")).status_code == 200
    _forget_link(client)


async def test_a_garbage_admin_cookie_does_not_lift_the_allowlist(client, link_key, incident):
    """The admin bypass above is granted on a VALIDATED session, never on a cookie merely
    being present — otherwise any link holder appends `admin_session=x` and walks past the
    allowlist into the report and print routes."""
    await _open_link(client)
    client.cookies.set("admin_session", "not-a-real-token")

    denied = await client.post(f"/api/incidents/{incident.id}/report/pdf")
    assert denied.status_code == 403, denied.text
    assert denied.json()["detail"] == DENIED_DETAIL
    # and the real admin surface stays shut
    assert (await client.get("/api/incident-link/secret")).status_code in (401, 403)
    _forget_link(client)


async def test_a_dead_session_can_still_redeem_the_next_link(client, db_session, link_key, incident):
    """The trap this pins: the exchange is the recovery path, so it must not be gated on the
    liveness of the cookie it is about to replace.

    Real sequence, not a corner case — it is the SECOND alarm of the day. A responder opens
    the link for Einsatz A. A is closed, which correctly kills that session. The next alarm
    arrives and they tap its link on the same phone, still carrying A's now-dead cookie. If
    the guard checks that cookie before letting the exchange run, the tap is refused and the
    only way out is clearing browser cookies — which nobody does at 3am, and which would
    make the feature fail permanently on every phone that ever used it once."""
    assert (await client.post("/api/incident-link/session", json={"token": _mint()})).status_code == 200

    incident.status = "abgeschlossen"
    incident.closed_at = datetime.now(UTC)
    await db_session.commit()
    # the session is dead, as designed — on the Einsatz's own route it says «closed» (D1)
    assert (await client.get(f"/api/incidents/{incident.id}")).status_code == 409

    nxt = _incident(title="Oelwehr Bahnhofstrasse 12", source_ref="alarm-the-next-one")
    db_session.add(nxt)
    await db_session.commit()
    await db_session.refresh(nxt)

    # …and the link to the NEW Einsatz still opens, on that same phone.
    r = await client.post("/api/incident-link/session", json={"token": _mint(ref="alarm-the-next-one")})
    assert r.status_code == 200, r.text
    assert r.json()["incident_id"] == str(nxt.id)
    assert (await client.get(f"/api/incidents/{nxt.id}")).status_code == 200
    _forget_link(client)


async def test_rotating_ends_sessions_that_are_already_open(client, db_session, link_key, incident):
    """Rotation has to reach the phone that already tapped the link, not just the ones that
    haven't. The session cookie is signed with the app's own secret, so nothing about
    re-keying would otherwise invalidate it — it would outlive the rotation by up to the
    session TTL. That would make rotation useless as the emergency lever, which is the one
    job it has: a link has gone somewhere it shouldn't and the operator wants it dead now."""
    assert (await client.post("/api/incident-link/session", json={"token": _mint()})).status_code == 200
    reads_before = await client.get(f"/api/incidents/{incident.id}")
    assert reads_before.status_code == 200, reads_before.text

    # Rotate at the store rather than through the admin endpoint (covered separately): this
    # test is about the guard, and a client holding an admin cookie alongside its link one
    # would have the link session stood aside for a different reason.
    row = await _config_row(db_session)
    row.incident_link_key = "rotated-to-something-else-at-least-32-bytes"
    await db_session.commit()

    after = await client.get(f"/api/incidents/{incident.id}")
    assert after.status_code == 403, after.text
    assert after.json()["detail"] == DENIED_DETAIL
    _forget_link(client)


async def test_deleting_the_key_ends_sessions_that_are_already_open(client, db_session, link_key, incident):
    """Deleting the key is how a station switches the feature off; an open session must not
    survive the switch."""
    assert (await client.post("/api/incident-link/session", json={"token": _mint()})).status_code == 200
    assert (await client.get(f"/api/incidents/{incident.id}")).status_code == 200

    row = await _config_row(db_session)
    row.incident_link_key = None
    await db_session.commit()

    after = await client.get(f"/api/incidents/{incident.id}")
    assert after.status_code == 403, after.text
    _forget_link(client)


async def test_a_link_during_running_einsaetze_waits_for_the_assignment(client, link_key, pooled_alarm, db_session):
    """The split-dispatch guard parks a Nachalarm while an Einsatz runs – a second incident would
    split the Lage. But «the» running Einsatz is a guess (hunt 24.11.2026, access-control F1): a
    second, unrelated call landed its responders on the first one. So the phone WAITS for the EL's
    assignment and is shown every running Einsatz, the oldest (where a Nachalarm is merged) marked;
    a tapped one opens there, and once the EL assigns the alarm the poll opens that Einsatz."""
    now = datetime.now(UTC)
    older = Incident(
        title="Zimmerbrand",
        source="divera",
        source_ref="999000",
        status="offen",
        started_at=now - timedelta(minutes=40),
    )
    newer = Incident(title="Ölspur", source="manual", status="offen", started_at=now - timedelta(minutes=5))
    db_session.add_all([older, newer])
    await db_session.commit()
    await db_session.refresh(older)
    await db_session.refresh(newer)

    before = len(await _incidents(db_session))
    token = _mint_divera()
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "awaiting" and "incident_id" not in body, "no Einsatz is guessed"
    assert LINK_COOKIE not in r.cookies, "and no session while it waits"
    assert [c["id"] for c in body["candidates"]] == [str(older.id), str(newer.id)]
    assert body["original"] == str(older.id)
    assert len(await _incidents(db_session)) == before, "no second Einsatz may be created"
    await db_session.refresh(pooled_alarm)
    assert pooled_alarm.is_taken is False, "the pool row stays, so the EL can still attach it"

    # the responder taps the second card: that Einsatz opens on this phone
    picked = await client.post("/api/incident-link/session", json={"token": token, "incident_id": str(newer.id)})
    assert picked.json() == {"incident_id": str(newer.id)}
    assert (await client.get(f"/api/incidents/{newer.id}")).status_code == 200, "the session is the chosen Einsatz's"
    _forget_link(client)
    # an id that is not a running candidate opens nothing
    stray = await client.post("/api/incident-link/session", json={"token": token, "incident_id": str(uuid.uuid4())})
    assert stray.json()["status"] == "awaiting"

    # the EL attaches the alarm to the first Einsatz: the next poll opens it
    pooled_alarm.taken_incident_id = older.id
    pooled_alarm.is_taken = True
    await db_session.commit()
    assigned = await client.post("/api/incident-link/session", json={"token": token})
    assert assigned.json() == {"incident_id": str(older.id)}


async def test_a_pick_from_a_list_that_emptied_opens_nothing_of_its_own(client, link_key, pooled_alarm, db_session):
    """The responder tapped a running Einsatz that closed in the meantime: no new Einsatz is opened
    from the alarm on that tap – the next plain poll decides as usual."""
    before = len(await _incidents(db_session))
    r = await client.post(
        "/api/incident-link/session", json={"token": _mint_divera(), "incident_id": str(uuid.uuid4())}
    )
    assert r.status_code == 404
    assert len(await _incidents(db_session)) == before


@pytest.mark.parametrize(
    "held",
    [
        pytest.param({"status": "abgeschlossen"}, id="closed-but-unarchived"),
        pytest.param({"status": "offen", "is_exercise": True}, id="running-uebung"),
    ],
)
async def test_a_link_opens_its_alarm_beside_what_is_not_a_running_real_einsatz(
    client, link_key, pooled_alarm, db_session, held
):
    """The link's split-dispatch rescue follows the auto-open guard: a closed Einsatz or an
    Übung is not where a real alarm's responders belong."""
    other = Incident(title="Vorher", source="manual", **held)
    db_session.add(other)
    await db_session.commit()

    r = await client.post("/api/incident-link/session", json={"token": _mint_divera()})
    assert r.status_code == 200, r.text
    assert r.json()["incident_id"] != str(other.id)
    await db_session.refresh(pooled_alarm)
    assert pooled_alarm.is_taken is True


# --- scope on routes that cannot express it -----------------------------------------------
#
# `enforce_link_scope` binds an allowlisted route to the token's incident by matching an
# `incident_id` PATH PARAMETER. `/api/media/{media_id}` is on the allowlist and carries no
# such parameter, so for that route the scope check had nothing to bind to and every media
# row was readable from any link. Media ids are UUID4 so nothing was enumerable, but D57
# promises an *incident-scoped* token, and these pin that promise where the mechanism that
# normally keeps it cannot reach.


async def _media_on(db, incident_id, *, kind: str = "photo") -> Media:
    """A media row whose bytes really exist — otherwise `get_media` 404s on the missing file
    and a scope test would pass without ever exercising the scope check."""
    key = storage.new_key("media", ".bin")
    storage.put_bytes(key, b"not-a-real-photo")
    m = Media(incident_id=incident_id, kind=kind, storage_key=key, content_type="image/jpeg")
    db.add(m)
    await db.commit()
    await db.refresh(m)
    return m


async def test_a_link_reads_media_from_its_own_incident(client, link_key, incident, db_session):
    mine = await _media_on(db_session, incident.id)
    await _open_link(client)
    r = await client.get(f"/api/media/{mine.id}")
    assert r.status_code == 200, f"a link must still see its own Einsatz's media: {r.text}"


async def test_a_link_cannot_read_media_from_another_incident(client, link_key, incident, db_session):
    """The regression. Before the fix this returned 200 with the other Einsatz's bytes."""
    other = Incident(title="Anderer Einsatz", source="manual", status="offen")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)
    theirs = await _media_on(db_session, other.id)

    await _open_link(client)
    r = await client.get(f"/api/media/{theirs.id}")
    assert r.status_code == 404, (
        "a link scoped to one Einsatz served another Einsatz's media — /api/media/{media_id} "
        "carries no incident_id for enforce_link_scope to bind to, so the handler must narrow "
        "it itself"
    )
    assert b"not-a-real-photo" not in r.content


async def test_a_link_cannot_read_a_tafel_page_rendition(client, link_key, incident, db_session):
    """`/api/media/{id}/page` is on no link allowlist (an Einsatz-Link session has no Tafel
    pages): another Einsatz's picture is refused, never rendered."""
    other = Incident(title="Anderer Einsatz", source="manual", status="offen")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)
    theirs = await _media_on(db_session, other.id)

    await _open_link(client)
    r = await client.get(f"/api/media/{theirs.id}/page")
    assert r.status_code == 403
    assert b"not-a-real-photo" not in r.content


async def test_a_link_session_receives_the_carto_basemap_key(client, link_key, incident, monkeypatch):
    """The regression this gate could introduce, and the reason it is not `actor is not None`.

    `LinkApp` mounts the WHOLE app — the AdF who tapped the alarm link gets the real map — but
    a link carries its own cookie and never an `access_token`, so `OptionalUser` sees nobody.
    Gating the CARTO key on a USER session would therefore hand a blank basemap to precisely
    the person furthest from a keyboard, and it would do it silently: tiles just stop.
    """
    monkeypatch.setattr(
        "app.api.config.integrations",
        lambda: ConfigIntegrations(cartoBasemapKey="carto-browser-key"),
    )

    # anonymous first: same endpoint, same station, no key
    assert "carto-browser-key" not in (await client.get("/api/config")).text

    await _open_link(client)
    r = await client.get("/api/config")
    assert r.status_code == 200, r.text
    assert r.json()["integrations"]["cartoBasemapKey"] == "carto-browser-key"

    # …and it goes away again with the link
    _forget_link(client)
    assert "carto-browser-key" not in (await client.get("/api/config")).text


async def test_a_link_page_gets_the_link_projection_beside_a_login_and_an_admin_cookie(
    client, link_key, incident, editor, admin_login, put_config
):
    """A page that speaks for its link is that link and nothing more. Its guest used to count as
    a PIN account when the phone was signed in too (`report.links`, the filing destinations),
    and an admin cookie in the same browser handed it the whole admin projection."""
    hook = "https://hooks.example.org/alarm?sig=SECRETSIG"
    form = {"id": "f1", "title": "Formular", "url": "https://forms.example.org/x"}
    await admin_login(client)
    r = await put_config(
        client,
        {
            "report": {"links": [form]},
            "alarms": {"webhooks": [hook]},
            "objectVisits": {"destinations": [{"id": "sp", "siteUrl": "https://contoso.sharepoint.com/sites/x"}]},
        },
    )
    assert r.status_code == 200, r.text
    assert (await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})).status_code == 200
    await _open_link(client)

    r = await client.get("/api/config", headers=LINK_PAGE)
    assert r.status_code == 200, r.text
    body = r.json()
    assert "partial" not in body and body["version"]  # a session: the document …
    assert body["report"]["links"] == []  # … as a link reads it
    assert body["objectVisits"]["destinations"] == []
    assert body["alarms"]["webhooks"] == []
    assert "SECRETSIG" not in r.text and "sharepoint.com" not in r.text

    # the ordinary app on the same device is still the account and the admin
    body = (await client.get("/api/config", headers=BARE_SITE)).json()
    assert [link["id"] for link in body["report"]["links"]] == ["f1"]
    assert body["alarms"]["webhooks"] == [hook]


async def test_a_link_beside_only_a_refresh_cookie_reads_as_the_link_on_every_route(
    client, link_key, incident, editor, admin_login, put_config
):
    """The phone was signed in, its 8 h access cookie ran out, and somebody taps the alarm link.
    `/api/auth/me` is then the link's guest — so `/api/config` must be the link's projection too,
    not the PIN account's (its refresh cookie still lies in the jar)."""
    await admin_login(client)
    form = {"id": "f1", "title": "Formular", "url": "https://forms.example.org/x"}
    assert (await put_config(client, {"report": {"links": [form]}})).status_code == 200
    client.cookies.clear()
    assert (await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})).status_code == 200
    client.cookies.delete(ACCESS_COOKIE)
    # refresh cookie alone, on the ordinary app: the device's own account, with the Formular links
    assert [link["id"] for link in (await client.get("/api/config", headers=BARE_SITE)).json()["report"]["links"]] == [
        "f1"
    ]

    await _open_link(client)
    assert (await client.get("/api/auth/me")).json()["link_scoped"] is True
    body = (await client.get("/api/config")).json()
    assert "partial" not in body and body["report"]["links"] == []


# --- the Rapport's view-only link ---------------------------------------------------------
#
# The other lifecycle: minted in the app by an editor, handed to somebody outside the station,
# and alive until it is revoked — including after the Einsatz is closed and archived, which is
# the normal case for it. Everything the alarm link is contained by still applies; only the
# liveness rule differs, so that is what these prove.


async def _login_editor(client, editor) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert r.status_code == 200, r.text


async def _mint_view_link(client, editor, incident) -> str:
    await _login_editor(client, editor)
    r = await client.post(f"/api/incidents/{incident.id}/view-link")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["enabled"] is True
    token = body["token"]
    assert token.startswith("v")
    client.cookies.delete(ACCESS_COOKIE)  # from here on we are the outsider holding the URL
    return token


async def test_view_link_is_idempotent_and_readable_again(client, editor, incident):
    """«Where was that link again» must not be the same gesture as «kill the old one»."""
    first = await _mint_view_link(client, editor, incident)
    await _login_editor(client, editor)
    again = (await client.post(f"/api/incidents/{incident.id}/view-link")).json()["token"]
    shown = (await client.get(f"/api/incidents/{incident.id}/view-link")).json()
    assert again == first
    assert shown["enabled"] is True and shown["token"] == first


async def test_view_link_needs_an_editor(client, viewer, incident):
    r = await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})
    assert r.status_code == 200, r.text
    assert (await client.post(f"/api/incidents/{incident.id}/view-link")).status_code == 403


async def test_view_link_opens_a_scoped_read_session(client, editor, incident):
    token = await _mint_view_link(client, editor, incident)
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 200, r.text
    assert r.json()["incident_id"] == str(incident.id)
    me = (await client.get("/api/auth/me")).json()
    assert me["role"] == "viewer" and me["link_scoped"] is True
    assert (await client.get(f"/api/incidents/{incident.id}/journal")).status_code == 200
    # …and it is still only a link session: the excluded routes stay excluded. POST, because
    # that is the method report/pdf is mounted under — a GET answers 405 before this guard ever
    # runs, which proves nothing about the guard.
    assert (await client.post(f"/api/incidents/{incident.id}/report/pdf", json={})).status_code == 403
    assert (await client.get(f"/api/media/{uuid.uuid4()}/peaks")).status_code == 403


async def test_view_link_survives_the_einsatz_being_closed_and_archived(client, editor, incident, db_session):
    """The whole point: it is handed out to show a FINISHED Einsatz."""
    token = await _mint_view_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    assert (await client.get(f"/api/incidents/{incident.id}/workspace")).status_code == 200

    inc = await db_session.get(Incident, incident.id)
    inc.status = "geschlossen"
    inc.is_archived = True
    await db_session.commit()

    assert (await client.get(f"/api/incidents/{incident.id}/workspace")).status_code == 200
    # a fresh tap works too, long after the Einsatz is over
    _forget_link(client)
    assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 200


async def test_revoking_kills_the_url_and_the_open_session(client, editor, incident):
    """A link that cannot expire has to be killable — and killable everywhere at once."""
    token = await _mint_view_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    assert (await client.get(f"/api/incidents/{incident.id}/workspace")).status_code == 200
    open_session = client.cookies[LINK_COOKIE]  # what somebody's phone is still holding

    _forget_link(client)
    await _login_editor(client, editor)
    r = await client.delete(f"/api/incidents/{incident.id}/view-link")
    assert r.json() == {"enabled": False, "token": None, "expires_at": None}
    client.cookies.delete(ACCESS_COOKIE)

    # that phone, unchanged, on its next request
    client.cookies.set(LINK_COOKIE, open_session)
    r = await client.get(f"/api/incidents/{incident.id}/workspace")
    assert r.status_code == 403
    _forget_link(client)
    # and the URL itself
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 401
    assert r.json()["detail"] == INVALID_TOKEN_DETAIL


async def test_revoked_and_unknown_view_links_answer_alike(client, editor, incident):
    """No probing here either — «revoked», «never existed» and «wrong Einsatz» are one answer."""
    token = await _mint_view_link(client, editor, incident)
    await _login_editor(client, editor)
    await client.delete(f"/api/incidents/{incident.id}/view-link")
    client.cookies.delete(ACCESS_COOKIE)
    for probe in (token, "vnope-not-a-real-secret", "v"):
        r = await client.post("/api/incident-link/session", json={"token": probe})
        assert r.status_code == 401, probe
        assert r.json()["detail"] == INVALID_TOKEN_DETAIL


async def _end_view_link(db_session, incident) -> None:
    """Move the link's end into the past – what 90 days do."""
    await db_session.refresh(incident)
    incident.view_link_expires_at = datetime.now(UTC) - timedelta(minutes=1)
    await db_session.commit()


async def test_a_view_link_says_that_it_ends_in_90_days(client, editor, incident):
    await _login_editor(client, editor)
    made = (await client.post(f"/api/incidents/{incident.id}/view-link")).json()
    ends = datetime.fromisoformat(made["expires_at"])
    assert abs(ends - (datetime.now(UTC) + timedelta(days=90))) < timedelta(minutes=1)
    # asking for it again shows the same link with the same end: it is not prolonged by looking
    again = (await client.post(f"/api/incidents/{incident.id}/view-link")).json()
    assert again == made


async def test_an_ended_view_link_says_so_and_nothing_about_the_einsatz(client, editor, incident, db_session):
    token = await _mint_view_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    assert (await client.get(f"/api/incidents/{incident.id}/workspace")).status_code == 200
    await _end_view_link(db_session, incident)

    # the phone that has it open, on its next request …
    open_page = await client.get(f"/api/incidents/{incident.id}/workspace")
    _forget_link(client)
    # … and the address itself
    opened = await client.post("/api/incident-link/session", json={"token": token})
    assert LINK_COOKIE not in opened.cookies
    for r in (open_page, opened):
        assert r.status_code == 410, r.text
        assert set(r.json()["detail"]) == {"code", "message"}
        assert r.json()["detail"]["code"] == "view_link_expired"
        assert incident.title not in r.text and str(incident.id) not in r.text
    # a wrong address stays the one answer it was
    r = await client.post("/api/incident-link/session", json={"token": "vnope-not-a-real-secret"})
    assert (r.status_code, r.json()["detail"]) == (401, INVALID_TOKEN_DETAIL)


async def test_a_new_link_after_the_end_is_another_address(client, editor, incident, db_session):
    """One tap makes a new one. The old address does not come back to life, and still says «ended»."""
    old = await _mint_view_link(client, editor, incident)
    await _end_view_link(db_session, incident)
    await _login_editor(client, editor)
    shown = (await client.get(f"/api/incidents/{incident.id}/view-link")).json()
    assert shown["enabled"] is False and shown["token"] is None and shown["expires_at"]

    new = await _mint_view_link(client, editor, incident)
    assert new != old
    assert (await client.post("/api/incident-link/session", json={"token": new})).status_code == 200
    _forget_link(client)
    assert (await client.post("/api/incident-link/session", json={"token": old})).status_code == 410

    # taking the new one back takes both: from then on neither says anything but «invalid»
    await _login_editor(client, editor)
    await client.delete(f"/api/incidents/{incident.id}/view-link")
    client.cookies.delete(ACCESS_COOKIE)
    for token in (old, new):
        assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 401


async def test_view_link_stays_scoped_to_its_own_incident(client, editor, incident, db_session):
    other = _incident(title="Anderer Einsatz", source_ref="alarm-other")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)

    token = await _mint_view_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    assert (await client.get(f"/api/incidents/{other.id}/workspace")).status_code == 403


async def test_view_link_does_not_need_the_stations_minting_key(client, editor, incident):
    """It is not the alerting system's link: no `incident_link_key` is configured here at all,
    and rotating one later must not touch it either."""
    token = await _mint_view_link(client, editor, incident)
    assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 200
    assert (await client.get(f"/api/incidents/{incident.id}/journal")).status_code == 200


# --- the crash sink (24.09.2026) ----------------------------------------------------------
#
# Feueralarm-Übung 23.09., 20:34:12: an iPhone on a link page POSTed a crash report and got
# this guard's 403, so the one device that had crashed said nothing. The sink is on every list
# now, and liveness-exempt — without widening anything else.

CRASH = {"kind": "render", "message": "Minified React error #185", "componentStack": "\n    at TwinTeamPill"}


async def test_an_alarm_link_may_report_a_crash(client, link_key, incident):
    await _open_link(client)
    r = await client.post("/api/diag/client-error", json=CRASH)
    assert r.status_code == 204, r.text
    # …and nothing else came with it: the export (its READ half) and the other named
    # exclusions stay refused
    for method, url in [("GET", "/api/diag/export"), ("POST", "/api/push/subscriptions")]:
        r = await client.request(method, url)
        assert r.status_code == 403, f"{method} {url}"
        assert r.json()["detail"] == DENIED_DETAIL


async def test_a_view_link_may_report_a_crash(client, editor, incident):
    token = await _mint_view_link(client, editor, incident)
    assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 200
    assert (await client.post("/api/diag/client-error", json=CRASH)).status_code == 204
    assert (await client.get("/api/diag/export")).status_code == 403


async def test_an_atemschutz_page_may_report_a_crash(client, editor, incident):
    await _open_atemschutz(client, editor, incident)
    r = await client.post("/api/diag/client-error", json=CRASH, headers=LINK_PAGE)
    assert r.status_code == 204, r.text


async def test_a_dead_link_page_still_reports_its_crash(client, link_key, incident, db_session, caplog):
    """The 20:34 shape: the Einsatz behind the session is over, so even an allowlisted read like
    /api/plan-scales is refused — but the crash it is showing still reaches the log. And the
    refusal says WHY in the server log, which on 23.09. nothing did."""
    import logging

    await _open_link(client)
    incident.status = "geschlossen"
    incident.closed_at = datetime.now(UTC)
    await db_session.commit()

    with caplog.at_level(logging.INFO, logger="kpfront.linkscope"):
        r = await client.get("/api/plan-scales")
    assert r.status_code == 403
    assert r.json()["detail"] == DENIED_DETAIL  # the holder still learns nothing more
    [line] = [rec.getMessage() for rec in caplog.records if rec.name == "kpfront.linkscope"]
    assert "GET /api/plan-scales" in line
    assert "Einsatz closed" in line
    assert "link=alarm" in line
    assert str(incident.id) in line

    assert (await client.post("/api/diag/client-error", json=CRASH)).status_code == 204


async def test_a_link_session_is_throttled_like_everyone_else(client, link_key, incident, monkeypatch):
    from app.api import diag

    monkeypatch.setattr(diag, "CLIENT_ERROR_BURST", 5)
    monkeypatch.setattr(diag, "CLIENT_ERROR_PER_MINUTE", 1)
    diag.client_error_limiter.reset()
    await _open_link(client)
    codes = [(await client.post("/api/diag/client-error", json=CRASH)).status_code for _ in range(50)]
    assert codes[:5] == [204] * 5
    assert set(codes[5:]) == {429}


# --- the Atemschutz link ------------------------------------------------------------------
#
# The third kind: minted by an editor from a RUNNING Einsatz, opened by somebody who is not on
# the FU, and the only link that writes. So these prove the shape of the write — three routes,
# two content rules, one Einsatz — far more than they prove that it works at all.


async def _mint_atemschutz_link(client, editor, incident) -> str:
    await _login_editor(client, editor)
    r = await client.post(f"/api/incidents/{incident.id}/atemschutz-link")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["enabled"] is True
    token = body["token"]
    assert token.startswith("a")
    client.cookies.delete(ACCESS_COOKIE)  # from here on we are the phone at the Eingang
    return token


async def _open_atemschutz(client, editor, incident) -> str:
    token = await _mint_atemschutz_link(client, editor, incident)
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 200, r.text
    assert r.json()["incident_id"] == str(incident.id)
    return token


@pytest.fixture
async def workspace(db_session, incident):
    """A workspace with a Trupp and something the link must never be able to touch."""
    incident.map_workspace_json = {"trupps": [{"id": "t1", "name": "Trupp 1"}], "shapes": [{"id": "s1"}]}
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


async def test_atemschutz_link_needs_an_editor_and_is_idempotent(client, viewer, editor, incident):
    r = await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})
    assert r.status_code == 200, r.text
    assert (await client.post(f"/api/incidents/{incident.id}/atemschutz-link")).status_code == 403
    client.cookies.delete(ACCESS_COOKIE)

    first = await _mint_atemschutz_link(client, editor, incident)
    await _login_editor(client, editor)
    again = (await client.post(f"/api/incidents/{incident.id}/atemschutz-link")).json()["token"]
    shown = (await client.get(f"/api/incidents/{incident.id}/atemschutz-link")).json()
    assert again == first
    assert shown["enabled"] is True and shown["token"] == first


async def test_handover_needs_a_tap_and_belongs_to_one_live_qr(client, editor, incident, db_session):
    url = f"/api/incidents/{incident.id}/atemschutz-link"
    confirm = f"{url}/confirmation"
    token = await _open_atemschutz(client, editor, incident)
    assert (await client.get(confirm)).json() == {"confirmed_at": None}
    assert (await client.post(f"/api/incidents/{uuid.uuid4()}/atemschutz-link/confirmation")).status_code == 403
    before = datetime.now(UTC)
    result = await client.post(confirm)
    assert result.status_code == 200
    receipt = result.json()
    assert set(receipt) == {"confirmed_at"}
    assert before <= datetime.fromisoformat(receipt["confirmed_at"]) <= datetime.now(UTC)
    assert (await client.post(confirm)).json() == receipt
    assert (await client.get(confirm)).json() == receipt
    rows = (await db_session.scalars(select(IncidentEvent).where(IncidentEvent.op_type == "link.handover"))).all()
    assert len(rows) == 1 and rows[0].user_id is None and not rows[0].payload_json

    _forget_link(client)
    await _login_editor(client, editor)
    assert (await client.post(confirm)).status_code == 403
    assert (await client.get(url)).json()["confirmed_at"] == receipt["confirmed_at"]
    assert (await client.delete(url)).is_success
    fresh = (await client.post(url)).json()["token"]
    assert fresh != token
    assert (await client.get(url)).json().get("confirmed_at") is None
    assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 401
    client.cookies.delete(ACCESS_COOKIE)
    await _open_link(client, fresh)
    assert (await client.get(confirm)).json() == {"confirmed_at": None}


@pytest.mark.parametrize(
    ("close", "reopen"),
    [({"is_archived": True}, {"is_archived": False}), ({"status": "abgeschlossen"}, {"status": "offen"})],
)
async def test_handover_does_not_follow_a_reopened_incident(client, editor, incident, close, reopen):
    url = f"/api/incidents/{incident.id}"
    token = await _open_atemschutz(client, editor, incident)
    confirm = f"{url}/atemschutz-link/confirmation"
    first = (await client.post(confirm)).json()["confirmed_at"]
    _forget_link(client)
    await _login_editor(client, editor)
    assert (await client.patch(url, json=close)).is_success
    assert (await client.patch(url, json=reopen)).is_success
    client.cookies.delete(ACCESS_COOKIE)
    await _open_link(client, token)
    assert (await client.get(confirm)).json() == {"confirmed_at": None}
    assert (await client.post(confirm)).json()["confirmed_at"] != first


async def test_simultaneous_handover_taps_return_one_receipt(client, editor, incident, engine):
    if engine.dialect.name != "postgresql":
        pytest.skip("PostgreSQL serializes taps with a row lock")
    await _open_atemschutz(client, editor, incident)
    url = f"/api/incidents/{incident.id}/atemschutz-link/confirmation"
    first, second = await asyncio.gather(client.post(url), client.post(url))
    assert first.status_code == second.status_code == 200
    assert first.json()["confirmed_at"] == second.json()["confirmed_at"]


async def test_handover_rejects_a_late_tap_after_close_or_revocation(client, editor, incident, db_session):
    url = f"/api/incidents/{incident.id}/atemschutz-link/confirmation"
    await _open_atemschutz(client, editor, incident)
    await db_session.refresh(incident)
    incident.is_archived = True
    await db_session.commit()
    assert (await client.post(url)).status_code in (403, 409)
    incident.is_archived = False
    incident.atemschutz_link_key = None
    await db_session.commit()
    assert (await client.post(url)).status_code == 403
    assert await db_session.scalar(select(IncidentEvent).where(IncidentEvent.op_type == "link.handover")) is None


async def test_atemschutz_link_cannot_be_minted_on_a_finished_einsatz(client, editor, incident, db_session):
    """It is the Atemschutzüberwachung of a RUNNING Einsatz. 409, not the exchange's blind
    404: the caller is a signed-in editor who knows the Einsatz exists."""
    incident.is_archived = True
    await db_session.commit()
    await _login_editor(client, editor)
    r = await client.post(f"/api/incidents/{incident.id}/atemschutz-link")
    assert r.status_code == 409, r.text


async def test_atemschutz_session_reports_its_kind(client, editor, incident):
    """The client paints a different app for this link than for a read-only one, so it has to
    be able to tell them apart — `link_scoped` alone cannot."""
    await _open_atemschutz(client, editor, incident)
    me = (await client.get("/api/auth/me")).json()
    assert me["role"] == "viewer"
    assert me["link_scoped"] is True
    assert me["link_kind"] == "atemschutz"
    assert me["link_incident_id"] == str(incident.id)


async def test_the_handed_over_board_answers_for_itself_on_a_signed_in_phone(client, editor, incident):
    """«Überwachung abgeben» to a colleague whose phone is signed in as well.

    The board is what that page has to show — the FU handed the QR over, not an account — and
    it used to be bought by signing the phone OUT first (lib/incidentLink · shedSession), which
    is precisely the coupling this is. The page now says it is a link page and gets the link
    session, while the login it did not ask about keeps working everywhere else.
    """
    token = await _mint_atemschutz_link(client, editor, incident)
    await _login_editor(client, editor)  # …and the colleague is a member too
    assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 200

    me = (await client.get("/api/auth/me", headers=LINK_PAGE)).json()
    assert me["link_kind"] == "atemschutz"
    assert me["link_incident_id"] == str(incident.id)
    # …and the same browser, on the bare site, is still nobody but themselves.
    assert (await client.get("/api/auth/me", headers=BARE_SITE)).json()["role"] == "editor"


async def test_a_read_only_link_says_so(client, link_key, editor, incident):
    """The other two kinds must not accidentally claim the write app."""
    await _open_link(client)
    assert (await client.get("/api/auth/me")).json()["link_kind"] == "alarm"
    _forget_link(client)
    token = await _mint_view_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    assert (await client.get("/api/auth/me")).json()["link_kind"] == "view"


async def test_the_slice_put_writes_trupps_and_nothing_else(client, editor, workspace, db_session):
    """The whole reason this route exists: a link holder replaces the Atemschutz roster and
    cannot touch the Karte — not even by saving a stale copy of a document they never see."""
    await _open_atemschutz(client, editor, workspace)
    r = await client.put(
        f"/api/incidents/{workspace.id}/workspace/trupps",
        json={"trupps": [{"id": "t1", "name": "Trupp 1", "status": "aktiv"}], "base_rev": workspace.workspace_rev},
    )
    assert r.status_code == 200, r.text
    # the answer is the revision alone — a phone on one bar has no use for the blob per tap
    assert r.json() == {"workspace": None, "workspace_rev": workspace.workspace_rev + 1}

    await db_session.refresh(workspace)
    saved = workspace.map_workspace_json
    assert saved["trupps"] == [{"id": "t1", "name": "Trupp 1", "status": "aktiv"}]
    assert saved["shapes"] == [{"id": "s1"}], "the rest of the workspace must survive untouched"


async def test_the_slice_put_conflicts_like_the_full_put(client, editor, workspace):
    """Same optimistic concurrency, same 409 body — the client 3-way-merges and retries."""
    await _open_atemschutz(client, editor, workspace)
    r = await client.put(
        f"/api/incidents/{workspace.id}/workspace/trupps",
        json={"trupps": [], "base_rev": workspace.workspace_rev + 5},
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["server_rev"] == workspace.workspace_rev


async def test_the_slice_put_does_not_latch_editor_opened(client, editor, workspace, db_session):
    """A phone at the Eingang is not «das KP-Tablet hat den Einsatz offen» — the latch feeds
    the capture view's «KP-Tablet aktiv» and the stats export drops what it never stamped."""
    await _open_atemschutz(client, editor, workspace)
    r = await client.put(
        f"/api/incidents/{workspace.id}/workspace/trupps",
        json={"trupps": [], "base_rev": workspace.workspace_rev},
    )
    assert r.status_code == 200, r.text
    await db_session.refresh(workspace)
    assert workspace.editor_opened_at is None


async def test_atemschutz_link_reaches_nothing_else_that_writes(client, editor, workspace):
    """Only the three board writes and the handover are allowed. Everything else an editor may do to this
    Einsatz besides them stays refused, with the same message as any other link."""
    await _open_atemschutz(client, editor, workspace)
    refused = [
        ("PUT", f"/api/incidents/{workspace.id}/workspace", {"workspace": {}, "base_rev": 0}),
        ("PATCH", f"/api/incidents/{workspace.id}", {"title": "Umbenannt"}),
        ("POST", f"/api/incidents/{workspace.id}/report/pdf", {}),
        ("POST", f"/api/incidents/{workspace.id}/atemschutz-link", None),
        ("DELETE", f"/api/incidents/{workspace.id}/atemschutz-link", None),
    ]
    for method, url, body in refused:
        r = await client.request(method, url, json=body)
        assert r.status_code == 403, f"{method} {url} answered {r.status_code}: {r.text[:200]}"
        assert r.json()["detail"] == DENIED_DETAIL, f"{method} {url}"


async def test_the_other_two_links_cannot_write_the_slice(client, link_key, editor, incident):
    """Read-only means read-only: adding a route to the Atemschutz set must not widen the
    alarm link or the Rapport view link by the same edit."""
    await _open_link(client)
    r = await client.put(f"/api/incidents/{incident.id}/workspace/trupps", json={"trupps": [], "base_rev": 0})
    assert r.status_code == 403 and r.json()["detail"] == DENIED_DETAIL
    _forget_link(client)

    token = await _mint_view_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    r = await client.put(f"/api/incidents/{incident.id}/workspace/trupps", json={"trupps": [], "base_rev": 0})
    assert r.status_code == 403 and r.json()["detail"] == DENIED_DETAIL


async def test_journal_takes_team_rows_only_and_stamps_them(client, editor, incident):
    """The link holds the Atemschutzüberwachung, not the Verlauf. A row of any other kind is
    the generic refusal — a 422 would tell a probing holder what the rule is."""
    await _open_atemschutz(client, editor, incident)
    at = datetime.now(UTC).isoformat()

    r = await client.post(
        f"/api/incidents/{incident.id}/journal",
        json={"entries": [{"id": "j1", "kind": "note", "at": at, "text": "Rauch aus dem Dach"}]},
    )
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL

    r = await client.post(
        f"/api/incidents/{incident.id}/journal",
        json={"entries": [{"id": "j2", "kind": "team", "at": at, "text": "Trupp 1 Kontakt"}]},
    )
    assert r.status_code == 201, r.text
    rows = (await client.get(f"/api/incidents/{incident.id}/journal")).json()["entries"]
    assert [e["row"]["id"] for e in rows] == ["j2"], "the refused row must not have landed"
    assert rows[0]["row"]["via"] == "atemschutz-link"


async def test_journal_refuses_a_patch_row_from_the_link(client, editor, incident):
    """RBAC audit S2: a «team» row with `patchOf` + `retracted`/`textEdit` is folded onto its
    target on every device and in the Rapport — a link could hide or reword any Verlauf row.
    It may patch its own rows only; anything else is the generic refusal."""
    at = datetime.now(UTC).isoformat()
    await _login_editor(client, editor)
    fu_row = {"id": "funk1", "t": "10:00", "at": at, "icon": "radio", "text": "Lagemeldung FU"}
    assert (await client.post(f"/api/incidents/{incident.id}/journal", json={"entries": [fu_row]})).status_code == 201
    await _open_atemschutz(client, editor, incident)

    patch = {"id": "tp-1-funk1", "kind": "team", "at": at, "text": "", "patchOf": "funk1", "retracted": True}
    r = await client.post(f"/api/incidents/{incident.id}/journal", json={"entries": [patch]})
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL
    rows = (await client.get(f"/api/incidents/{incident.id}/journal")).json()["entries"]
    assert [e["row"]["id"] for e in rows] == ["funk1"]

    own = {"id": "t1", "kind": "team", "at": at, "text": "Trupp 1 Kontakt"}
    fix = {"id": "tp-2-t1", "kind": "team", "at": at, "text": "", "patchOf": "t1", "textEdit": "Trupp 2 Kontakt"}
    assert (await client.post(f"/api/incidents/{incident.id}/journal", json={"entries": [own]})).status_code == 201
    assert (await client.post(f"/api/incidents/{incident.id}/journal", json={"entries": [fix]})).status_code == 201


async def test_a_signed_in_writer_cannot_claim_a_link_via(client, editor, incident):
    """`via` is the server's provenance stamp: an editor's row claiming it would print as the
    link's in the Verlauf and the Rapport."""
    await _login_editor(client, editor)
    row = {"id": "v1", "at": datetime.now(UTC).isoformat(), "text": "Trupp 1", "kind": "team", "via": "atemschutz-link"}
    r = await client.post(f"/api/incidents/{incident.id}/journal", json={"entries": [row]})
    assert r.status_code == 201, r.text
    assert "via" not in r.json()["entries"][0]["row"]


async def test_link_cannot_smuggle_an_unsafe_url_into_a_team_row(client, editor, incident):
    """H1: rows are stored verbatim and their `files[].url`/`photoUrls` render as raw hrefs
    on every full session's screen — so the link path, which may append team rows, must not
    be a javascript:-URL injection channel. Safe media URLs keep working."""
    await _open_atemschutz(client, editor, incident)
    at = datetime.now(UTC).isoformat()

    r = await client.post(
        f"/api/incidents/{incident.id}/journal",
        json={
            "entries": [
                {
                    "id": "jx1",
                    "kind": "team",
                    "at": at,
                    "text": "Trupp 1",
                    "files": [{"url": "javascript:alert(1)", "name": "Plan.pdf"}],
                }
            ]
        },
    )
    assert r.status_code == 422, r.text

    r = await client.post(
        f"/api/incidents/{incident.id}/journal",
        json={"entries": [{"id": "jx2", "kind": "team", "at": at, "text": "Trupp 1", "photoUrls": ["/api/media/abc"]}]},
    )
    assert r.status_code == 201, r.text


async def test_events_take_atemschutz_op_types_only(client, editor, incident):
    """Same rule on the chain, plus the provenance it exists to record: these rows did not
    come from the FU tablet, and `source` has to say so."""
    await _open_atemschutz(client, editor, incident)

    r = await client.post(
        f"/api/incidents/{incident.id}/events", json={"events": [{"op_type": "draw.create", "payload": {}}]}
    )
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL

    r = await client.post(
        f"/api/incidents/{incident.id}/events",
        json={"events": [{"op_type": "atemschutz.contact", "payload": {"trupp": "t1"}}]},
    )
    assert r.status_code == 201, r.text
    ev = r.json()[0]
    assert ev["op_type"] == "atemschutz.contact"
    assert ev["source"] == "atemschutz-link"
    assert ev["user_id"] is None, "there is no account behind a link — nothing may be attributed to one"


async def test_an_editor_still_writes_anything(client, editor, incident):
    """The content rules are the LINK's, not the route's. Switching these endpoints off
    `CurrentEditor` must not have narrowed what a signed-in editor may append."""
    await _login_editor(client, editor)
    r = await client.post(
        f"/api/incidents/{incident.id}/journal",
        json={"entries": [{"id": "j9", "kind": "note", "at": datetime.now(UTC).isoformat(), "text": "Notiz"}]},
    )
    assert r.status_code == 201, r.text
    assert "via" not in r.json()["entries"][0]["row"]
    r = await client.post(
        f"/api/incidents/{incident.id}/events", json={"events": [{"op_type": "draw.create", "payload": {}}]}
    )
    assert r.status_code == 201, r.text
    assert r.json()[0]["source"] == "client"


async def test_closing_the_einsatz_kills_an_open_atemschutz_session(client, editor, incident, db_session):
    """It has the alarm link's lifetime, not the view link's — checked per request."""
    await _open_atemschutz(client, editor, incident)
    assert (await client.get(f"/api/incidents/{incident.id}/workspace")).status_code == 200

    inc = await db_session.get(Incident, incident.id)
    inc.status = "geschlossen"
    inc.is_archived = True
    await db_session.commit()

    r = await client.put(f"/api/incidents/{incident.id}/workspace/trupps", json={"trupps": [], "base_rev": 0})
    # refused — as CLOSED, with the headers every closed answer carries (D1, 25.09.2026): the Tafel
    # read an unexplained 403 as a sync hiccup and kept taking entries it could never deliver
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "incident_closed"
    r = await client.get(f"/api/incidents/{incident.id}/workspace?since=0")
    assert r.status_code == 409 and r.headers["X-Incident-Open"] == "0"
    # a station-wide route keeps the one generic refusal — nothing to probe there
    assert (await client.get("/api/plan-scales")).status_code == 403


async def test_a_second_close_reaches_the_atemschutz_link_too(client, editor, incident, db_session):
    """D1: close, reopen, close again — the Link must hear the SECOND close exactly like the first."""
    await _open_atemschutz(client, editor, incident)
    inc = await db_session.get(Incident, incident.id)
    for archived in (True, False, True):
        inc.is_archived = archived
        await db_session.commit()
        r = await client.get(f"/api/incidents/{incident.id}/workspace?since=0")
        if archived:
            assert r.status_code == 409, r.text
            assert r.headers["X-Incident-Open"] == "0"
        else:
            assert r.status_code in (200, 304), r.text


async def test_revoking_kills_the_url_and_the_open_atemschutz_session(client, editor, workspace):
    """The lever the editor has while the Einsatz keeps running: the phone goes home, or the
    QR ends up somewhere it should not, and the link dies without closing anything."""
    token = await _open_atemschutz(client, editor, workspace)
    assert (await client.get(f"/api/incidents/{workspace.id}/workspace")).status_code == 200
    open_session = client.cookies[LINK_COOKIE]

    _forget_link(client)
    await _login_editor(client, editor)
    assert (await client.delete(f"/api/incidents/{workspace.id}/atemschutz-link")).json() == {
        "enabled": False,
        "token": None,
        "expires_at": None,
    }
    client.cookies.delete(ACCESS_COOKIE)

    client.cookies.set(LINK_COOKIE, open_session)  # that phone, unchanged, on its next request
    r = await client.put(
        f"/api/incidents/{workspace.id}/workspace/trupps",
        json={"trupps": [], "base_rev": workspace.workspace_rev},
    )
    assert r.status_code == 403, r.text
    _forget_link(client)

    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 401
    assert r.json()["detail"] == INVALID_TOKEN_DETAIL


async def test_atemschutz_link_stays_scoped_to_its_own_incident(client, editor, incident, db_session):
    other = _incident(title="Anderer Einsatz", source_ref="alarm-other-as")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)

    await _open_atemschutz(client, editor, incident)
    r = await client.put(f"/api/incidents/{other.id}/workspace/trupps", json={"trupps": [], "base_rev": 0})
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL


async def test_an_atemschutz_link_to_a_closed_einsatz_says_closed(client, editor, incident, db_session):
    """A closed Einsatz is said as CLOSED to the holder of its own secret (staging r6, F2): the
    same 409 `incident_closed` a running session gets, so the reloaded page shows the closed card
    and follows the reopen instead of «eben erst eingetroffen» → «nicht abrufbar». Still no
    session; a revoked or unknown secret stays the 401."""
    token = await _mint_atemschutz_link(client, editor, incident)
    inc = await db_session.get(Incident, incident.id)
    closed_at = datetime(2026, 9, 26, 3, 12, tzinfo=UTC)
    inc.status = "geschlossen"
    inc.closed_at = closed_at
    await db_session.commit()

    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "incident_closed"
    assert r.json()["detail"]["closed_at"] == closed_at.isoformat()
    assert r.headers["X-Incident-Open"] == "0"
    assert LINK_COOKIE not in r.cookies

    # archived is closed all the same
    inc.status = "offen"
    inc.is_archived = True
    await db_session.commit()
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 409, r.text
    assert LINK_COOKIE not in r.cookies

    # …and «Wieder öffnen» opens the same link again — nothing to re-mint
    inc.is_archived = False
    await db_session.commit()
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 200, r.text
    assert LINK_COOKIE in r.cookies
    _forget_link(client)

    for probe in ("anope-not-a-real-secret", "a"):
        r = await client.post("/api/incident-link/session", json={"token": probe})
        assert r.status_code == 401, probe
        assert r.json()["detail"] == INVALID_TOKEN_DETAIL


# --- the alarm link, minted in the app ------------------------------------------------------
#
# `POST …/einsatz-link` is not a fourth kind of link: it is the FIRST one, produced by an editor
# on the Schadenplatz instead of by the alerting system, so the Zentrale/EL/Nachbarwehr can be
# handed a live read-only view mid-Einsatz. So what these prove is mostly that nothing about the
# resulting session is new — same key, same allowlist, same two liveness conditions — plus the
# permission matrix on the mint itself, which is the actually new surface.


async def _mint_einsatz_link(client, editor, incident) -> str:
    await _login_editor(client, editor)
    r = await client.post(f"/api/incidents/{incident.id}/einsatz-link")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["enabled"] is True
    client.cookies.delete(ACCESS_COOKIE)  # from here on we are whoever was handed the address
    return body["token"]


async def test_einsatz_link_needs_the_station_key(client, editor, incident):
    """Fail-closed, and with the exchange's own answer for it: no minting key → the whole link
    surface is off. 403 rather than the 409 a finished Einsatz gets, because the sheet has to
    tell the two apart — one sends the operator to der Verwaltung, the other is just «zu spät»."""
    await _login_editor(client, editor)
    r = await client.post(f"/api/incidents/{incident.id}/einsatz-link")
    assert r.status_code == 403, r.text
    # Structured, because the sheet has to tell THIS 403 from every other one: only this one
    # earns «In der Verwaltung einrichten». The German sentence is still there for people.
    assert r.json()["detail"] == {"code": NO_KEY_CODE, "message": NO_KEY_DETAIL}

    # …and the exchange answers it identically, so the app can never offer a link nothing redeems
    r = await client.post("/api/incident-link/session", json={"token": _mint()})
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == {"code": NO_KEY_CODE, "message": NO_KEY_DETAIL}


async def test_other_403s_carry_no_such_code(client, link_key, viewer, incident):
    """The discrimination has to cut both ways: a refusal that is NOT «kein Schlüssel» must not
    look like one, or the sheet sends the operator to a Verwaltung screen that cannot help. A
    viewer's «Bearbeiter-Berechtigung erforderlich» is the 403 they will actually hit."""
    r = await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/incidents/{incident.id}/einsatz-link")
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == "Bearbeiter-Berechtigung erforderlich"


async def test_einsatz_link_needs_an_editor(client, viewer, link_key, incident):
    """A viewer may read this Einsatz. Minting an address that lets anybody else read it is a
    different power, and it is the editor's."""
    r = await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})
    assert r.status_code == 200, r.text
    assert (await client.post(f"/api/incidents/{incident.id}/einsatz-link")).status_code == 403


async def test_einsatz_link_is_refused_without_any_session(client, link_key, incident):
    assert (await client.post(f"/api/incidents/{incident.id}/einsatz-link")).status_code in (401, 403)


async def test_a_link_session_cannot_mint_another_link(client, link_key, editor, incident):
    """The containment that matters most: a read-only holder handing the Einsatz on to further
    people would make the allowlist a suggestion. Refused for all three kinds, with the one
    message every other refusal uses."""
    await _open_link(client)
    r = await client.post(f"/api/incidents/{incident.id}/einsatz-link")
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL
    _forget_link(client)

    for token in (
        await _mint_view_link(client, editor, incident),
        await _mint_atemschutz_link(client, editor, incident),
    ):
        await client.post("/api/incident-link/session", json={"token": token})
        r = await client.post(f"/api/incidents/{incident.id}/einsatz-link")
        assert r.status_code == 403, r.text
        assert r.json()["detail"] == DENIED_DETAIL
        _forget_link(client)


async def test_einsatz_link_cannot_be_minted_on_a_finished_einsatz(client, editor, link_key, incident, db_session):
    """It has the alarm link's lifetime, so on a closed Einsatz it would be dead on arrival —
    409 rather than an address that never works."""
    incident.is_archived = True
    await db_session.commit()
    await _login_editor(client, editor)
    r = await client.post(f"/api/incidents/{incident.id}/einsatz-link")
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert "abgeschlossen" in detail
    assert "—" not in detail, "house style is the spaced en dash (–)"


async def test_einsatz_link_is_the_same_address_every_time(client, editor, link_key, incident):
    """Derived, not stored — so «wo war der Link nochmal» hands back the one already circulating
    instead of a second, equally valid address nobody can tell from the first."""
    first = await _mint_einsatz_link(client, editor, incident)
    await _login_editor(client, editor)
    again = (await client.post(f"/api/incidents/{incident.id}/einsatz-link")).json()["token"]
    assert again == first


async def test_einsatz_link_opens_a_read_only_alarm_session(client, editor, link_key, incident):
    """The whole claim: an app-minted token is an ALARM link. Same session, same `link_kind`,
    same excluded routes — nothing about it is a new kind of access."""
    token = await _mint_einsatz_link(client, editor, incident)
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 200, r.text
    assert r.json()["incident_id"] == str(incident.id)

    me = (await client.get("/api/auth/me")).json()
    assert me["role"] == "viewer" and me["link_scoped"] is True
    assert me["link_kind"] == "alarm"
    assert (await client.get(f"/api/incidents/{incident.id}/workspace")).status_code == 200
    # …and it is still only a link session
    assert (await client.post(f"/api/incidents/{incident.id}/report/pdf", json={})).status_code == 403
    assert (
        await client.put(f"/api/incidents/{incident.id}/workspace/trupps", json={"trupps": [], "base_rev": 0})
    ).status_code == 403


async def test_einsatz_link_works_for_an_einsatz_no_alarm_ever_named(client, editor, link_key, db_session):
    """The reason an app-minted token names the incident by id: a manual Einsatz — and every
    Übung — has no `source_ref` at all, so the (src, ref) pair the alerting system uses could
    not name it. This is precisely the Einsatz somebody wants to share during a drill."""
    inc = Incident(title="Übung Hauptstrasse", source="manual", status="offen", is_exercise=True)
    db_session.add(inc)
    await db_session.commit()
    await db_session.refresh(inc)

    token = await _mint_einsatz_link(client, editor, inc)
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 200, r.text
    assert r.json()["incident_id"] == str(inc.id)


async def test_einsatz_link_stays_scoped_to_its_own_incident(client, editor, link_key, incident, db_session):
    other = _incident(title="Anderer Einsatz", source_ref="alarm-other-el")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)

    token = await _mint_einsatz_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    assert (await client.get(f"/api/incidents/{other.id}/workspace")).status_code == 403


async def test_einsatz_link_dies_with_the_einsatz_and_with_the_key(client, editor, link_key, incident, db_session):
    """Both liveness conditions of the alarm link, unchanged — closing the Einsatz ends it, and
    so does rotating the station's key, which is the only way to take one back early."""
    token = await _mint_einsatz_link(client, editor, incident)
    await client.post("/api/incident-link/session", json={"token": token})
    assert (await client.get(f"/api/incidents/{incident.id}/workspace")).status_code == 200

    row = await _config_row(db_session)
    row.incident_link_key = "rotated-to-something-else-at-least-32-bytes"
    await db_session.commit()
    r = await client.get(f"/api/incidents/{incident.id}/workspace")
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == DENIED_DETAIL
    # …and the URL itself no longer verifies against the new key
    _forget_link(client)
    assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 401

    row.incident_link_key = MINT_KEY
    incident.status = "geschlossen"
    incident.closed_at = datetime.now(UTC)
    await db_session.commit()
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 404, r.text
    assert r.json()["detail"] == NOT_AVAILABLE_DETAIL


async def test_a_forged_incident_claim_is_the_one_refusal(client, link_key, incident):
    """The `inc` claim is only ever read after the station key's own signature held, but a
    malformed one is attacker-supplied all the same — a refusal, never a 500."""
    for bad in ("not-a-uuid", "", 42, str(uuid.uuid4())):
        r = await client.post(
            "/api/incident-link/session",
            json={"token": jwt.encode({"type": LINK_TOKEN_TYPE, "inc": bad}, MINT_KEY, algorithm="HS256")},
        )
        assert r.status_code in (401, 404), f"{bad!r} → {r.status_code} {r.text[:120]}"
        assert LINK_COOKIE not in r.cookies


async def test_minting_records_one_row_in_the_chain(client, editor, link_key, incident, db_session):
    """«Der laufende Einsatz wurde ausserhalb der FU lesbar» is worth a row — once. Showing the
    same QR again is not a second such moment, and there is no stored secret to tell them apart,
    so the chain itself is asked."""
    from app.models import IncidentEvent

    await _mint_einsatz_link(client, editor, incident)
    await _login_editor(client, editor)
    await client.post(f"/api/incidents/{incident.id}/einsatz-link")

    rows = list(
        (await db_session.execute(select(IncidentEvent).where(IncidentEvent.source == "einsatz-link"))).scalars()
    )
    assert len(rows) == 1, "one row per Einsatz, not per look"
    assert rows[0].payload_json == {"einsatz_link": True}


async def test_one_row_per_einsatz_holds_on_every_engine(client, editor, link_key, incident, db_session):
    """What ENFORCES «once» is the partial unique index, not the check-then-append that reads
    for it. The handler's SELECT is a race, and the incident-row lock it runs under is a no-op
    on SQLite — so on a dev machine a StrictMode double mount wrote the moment into the hash
    chain twice. The database refuses the second row whatever the engine.
    """
    from app.audit import append_event
    from app.models import IncidentEvent

    await _mint_einsatz_link(client, editor, incident)
    other = _incident(title="Zweiter Einsatz", source_ref="alarm-second-el")
    db_session.add(other)
    await db_session.commit()

    # In the savepoint the handler itself uses, so the loser of the race loses harmlessly and
    # the session (and the chain) stay usable — which is the other half of the fix.
    with pytest.raises(IntegrityError):
        async with db_session.begin_nested():
            await append_event(
                db_session,
                incident_id=incident.id,
                op_type="meta.change",
                source="einsatz-link",
                payload={"einsatz_link": True},
            )

    # …and it is per Einsatz, not global: the next Einsatz gets its own row.
    await append_event(
        db_session,
        incident_id=other.id,
        op_type="meta.change",
        source="einsatz-link",
        payload={"einsatz_link": True},
    )
    await db_session.commit()
    rows = (
        await db_session.execute(select(IncidentEvent.incident_id).where(IncidentEvent.source == "einsatz-link"))
    ).scalars()
    assert sorted(str(i) for i in rows) == sorted({str(incident.id), str(other.id)})


async def test_losing_the_mint_race_still_hands_back_the_link(client, editor, link_key, incident, monkeypatch):
    """The loser of that race must still get its token: both callers are the same sheet asking
    the same question, and «der Link liess sich nicht erstellen» because somebody else recorded
    the moment first would be a 500 for no reason at all."""
    from app import audit

    async def _already_there(*_a, **_kw):
        raise IntegrityError("INSERT …", None, Exception("duplicate key"))

    monkeypatch.setattr(audit, "append_event", _already_there)
    await _login_editor(client, editor)
    r = await client.post(f"/api/incidents/{incident.id}/einsatz-link")
    assert r.status_code == 200, r.text
    assert r.json()["token"]
