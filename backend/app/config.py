"""Application configuration (pydantic-settings).

A single standalone backend for kp-front. Same-origin in production (FastAPI serves
the SPA), so there is no CORS config and cookies are SameSite=Lax.
"""

import logging
import os
import secrets
import sys
from datetime import timedelta

import httpx
from pydantic import Field, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from . import live_link
from .offsite_store import PUBLIC_KEY

logger = logging.getLogger(__name__)


def is_production() -> bool:
    """Production when explicitly flagged, or auto-detected on Railway.

    Self-hosters (docker-compose on a VPS) set ``ENVIRONMENT=production`` (or ``APP_ENV``);
    Railway is still auto-detected via its injected env vars so existing deploys need no
    change. Being production makes SECRET_KEY mandatory (stable PIN/JWT signing), turns on
    Secure cookies, hides /docs, and hands schema ownership to Alembic.
    """
    env = (os.getenv("ENVIRONMENT") or os.getenv("APP_ENV") or "").strip().lower()
    if env in {"production", "prod", "staging"}:
        return True
    if env in {"development", "dev", "local", "test"}:
        return False
    railway_indicators = (
        "RAILWAY_ENVIRONMENT",
        "RAILWAY_PROJECT_ID",
        "RAILWAY_SERVICE_ID",
        "RAILWAY_STATIC_URL",
        "RAILWAY_PUBLIC_DOMAIN",
    )
    return any(os.getenv(k) is not None for k in railway_indicators)


def is_staging() -> bool:
    """A staging copy of production (docs/DEPLOYMENT.md · «A staging copy on Railway»):
    ``ENVIRONMENT``/``APP_ENV`` = staging, or the Railway environment named «staging»."""
    names = ("ENVIRONMENT", "APP_ENV", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_ENVIRONMENT")
    return any((os.getenv(n) or "").strip().lower() == "staging" for n in names)


def external_delivery_allowed() -> bool:
    """May this deployment WRITE to an external archive (the Einsatz-Ablage, the Objektbesuche
    delivery)? Not on staging, unless ``STAGING_EXTERNAL_DELIVERY=1`` says so on purpose.

    ⚠️ Staging runs on a copy of prod's database – its archive destinations and export
    credentials included (hunt 24.11.2026, ops-integrations F1) – and its own scheduler, with no
    lease shared with prod: a copied pending delivery could replace a file in prod's SharePoint.
    The refresh script clears the copies; this gate also holds for a copy made any other way."""
    return not is_staging() or os.getenv("STAGING_EXTERNAL_DELIVERY", "").strip() == "1"


def offsite_backup_allowed() -> bool:
    """May this deployment write to and delete from the off-site backup folder? Only the real
    production: a staging copy or a second Railway environment can carry its variables."""
    environment = os.getenv("RAILWAY_ENVIRONMENT_NAME") or os.getenv("RAILWAY_ENVIRONMENT") or "production"
    return is_production() and not is_staging() and environment.strip().lower() == "production"


def _safe_target(url: str) -> bool:
    try:
        parsed = httpx.URL(url)
    except httpx.InvalidURL:
        return False
    local = parsed.host in ("localhost", "127.0.0.1", "::1")
    return bool(parsed.host) and (parsed.scheme == "https" or (parsed.scheme == "http" and local))


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        # A refused start prints the validation error; without this, the values beside it.
        hide_input_in_errors=True,
    )

    # --- Meta ---
    project_name: str = "kp-front API"
    version: str = "0.14.0"
    api_prefix: str = "/api"

    # --- Build stamp: WHICH build is running ---
    # A release number alone cannot tell a from-source build of `main` apart from a published
    # image of the same tag — both answer "0.6.0", which made two install bugs undebuggable.
    # These come in as build args baked into the image (see the Dockerfile's runtime stage);
    # Railway additionally injects RAILWAY_GIT_COMMIT_SHA for the declared ARG. Empty in a
    # plain `uv run` dev process, where the checkout in front of you is the answer.
    git_sha: str = ""
    build_time: str = ""  # ISO-8601 UTC, stamped at image build

    # --- Uvicorn ---
    # S104 suppressed: binding all interfaces is correct for a containerised service — the container
    # network, not the process, is the boundary. Same call kp-rueck's bandit B104 annotation makes.
    host: str = "0.0.0.0"  # noqa: S104
    port: int = 8000

    # --- Database ---
    database_url: str = "postgresql+asyncpg://kpfront:kpfront@localhost:5434/kpfront"

    @field_validator("database_url", mode="before")
    @classmethod
    def _asyncpg_url(cls, v: str) -> str:
        if v.startswith("postgresql://") and not v.startswith("postgresql+asyncpg://"):
            return v.replace("postgresql://", "postgresql+asyncpg://", 1)
        return v

    # --- Security: SECRET_KEY both signs JWTs and peppers PINs ---
    secret_key: str = ""

    @field_validator("secret_key", mode="before")
    @classmethod
    def _secret(cls, v: str | None) -> str:
        if not v:
            if is_production():
                raise ValueError("SECRET_KEY is required in production (openssl rand -hex 32).")
            generated = secrets.token_hex(32)
            # ⚠️ STDERR, never stdout. Importing this module is the first thing every
            # `app.admin_*` CLI does, and those CLIs write their PAYLOAD to stdout. The
            # config-as-code path in `docs/SETUP.md §3` opens with a redirect:
            #     uv run python -m app.admin_config example > ~/kp-station/config.json
            # With this line on stdout the file began with «🔑 …» instead of «{», so the very
            # next documented command died with "is not valid JSON: Expecting value: line 1
            # column 1". It also printed above `--help`. Anything that is not the payload
            # belongs on stderr; that keeps every redirect and pipe in the docs correct without
            # this module having to know which subcommand is running (it has no business
            # sniffing argv, and a notice that vanishes for some commands is a notice an
            # operator learns not to trust).
            #
            # The WORDING is load-bearing too. SETUP §7.1 warns that changing SECRET_KEY
            # invalidates every PIN, and «Generated development SECRET_KEY» read as though this
            # process had just done that to the operator's deployment. It has not: this key
            # exists only inside this process and dies with it.
            print(
                "\U0001f511 No SECRET_KEY is set, so this process made up a throwaway one "
                f"({generated[:8]}…) for itself. It is never stored, it is different on every "
                "start, and it changes nothing about your deployment's own SECRET_KEY. Fine "
                "for local development; production refuses to boot without a real one.",
                file=sys.stderr,
            )
            return generated
        if len(v) < 32:
            raise ValueError("SECRET_KEY must be at least 32 characters (openssl rand -hex 32).")
        return v

    algorithm: str = "HS256"
    access_token_expire_minutes: int = 480  # 8h
    # 90 days, not 7 (3am sweep §1.4, 23.10.2026): a volunteer whose alarms are weeks apart met
    # «Wer bist du?» + PIN on nearly every alarm, and an alarm push the app cannot open into a live
    # session is a notification, not an alarm. Rotation and revocation rules are unchanged: every
    # refresh mints a one-time successor, a PIN reset or a role change ends the session at once.
    # The service worker refreshes on every delivered push while no app window is open
    # (public/sw-notify.js · renewOnPush), so a phone that receives alarms stays signed in while
    # its refresh token is still valid when a push arrives – once its updated worker is installed,
    # which takes one opening of the app after the deploy (hunt 11.12.2026).
    refresh_token_expire_days: int = 90
    # How long a just-rotated refresh token is still answered — with the SAME successor, never a
    # second one (auth/security · successor_jti). Covers a rotation whose answer never arrived:
    # the page reloaded mid-POST, the tablet lost the network. 0 = strictly one-time.
    refresh_reuse_grace_seconds: int = Field(default=60, ge=0, le=600)

    # PIN policy: 6–12 digits (06.09. — was exactly 6). The login pad no longer announces a
    # length, so a station may hand out longer PINs; existing 6-digit hashes keep verifying.
    # Mirrored in the frontend as PIN_MIN_LENGTH / PIN_MAX_LENGTH (src/components/PinPad.tsx).
    pin_min_length: int = 6
    pin_max_length: int = 12
    pin_bcrypt_rounds: int = 12

    @model_validator(mode="after")
    def _pin_length_bounds(self) -> "Settings":
        """Refuse an inverted range at boot: with min > max no PIN can ever validate, and the
        failure would otherwise surface as every SEED_PIN and admin PIN being rejected with a
        range message that is satisfiable by nothing — a silent lockout, not a config error."""
        if self.pin_min_length > self.pin_max_length:
            raise ValueError("PIN_MIN_LENGTH must not exceed PIN_MAX_LENGTH.")
        return self

    # Cooldown limiter (availability-safe; never permanent)
    pin_free_attempts: int = 5
    pin_cooldown_steps_seconds: list[int] = [5, 10, 30, 60, 120]

    # Capture-surface throttle (per client IP; token bucket, app/auth/capture_limiter.py).
    # Sized so a FAST legit operator (rapid stepper taps ≈ 2–3 req/s in bursts) never
    # trips it: a 120-deep burst plus 2 req/s sustained refill means even continuous
    # 3 req/s tapping lasts ~2 minutes before the first 429 — only scripted abuse of the
    # long-lived poster token gets throttled. Never permanent (refills by itself).
    capture_rate_burst: int = 120
    capture_rate_per_minute: int = 120

    # Live-position throttle (same token bucket, own bucket + own sizing). This surface has a
    # known machine cadence — one POST per ~20 s per phone, plus a burst when a fix arrives
    # after a move — so it does not need capture's human-tapping headroom. 30-deep burst plus
    # 30/min sustained still leaves room for several phones behind one NAT/LTE egress IP,
    # which is the normal case at an Einsatz, while a scripted flood trips in seconds.
    position_rate_burst: int = 30
    position_rate_per_minute: int = 30

    # How long a self-reported position survives without an update before the hourly sweep
    # deletes it. Backstop for the Einsatz nobody closes — closing deletes the rows outright.
    position_ttl_hours: int = 6

    # How many trusted reverse-proxy hops sit in front of this app (app/auth/client_ip.py).
    # This is the ONLY thing that makes `X-Forwarded-For` trustworthy — the header is plain and
    # forgeable, so a rate-limit key derived from it lets a direct client mint unlimited buckets
    # (security audit SEC-08). SAFE DEFAULT 0: XFF is ignored entirely and the direct peer is the
    # key. When set to N, exactly the N rightmost XFF entries are honoured as trusted hops and the
    # client is taken from just left of them; a shorter chain than promised falls back to the peer.
    # ⚠️ Railway/Caddy same-origin deployment: the reverse proxy is the one trusted hop, so set
    # TRUSTED_FORWARDED_HOPS=1 there or every request keys on the proxy's address (one shared
    # bucket) and the per-source throttle collapses. Add one hop per additional trusted proxy.
    trusted_forwarded_hops: int = 0

    # --- Incident view links (logged-out read-only session; app/auth/incident_link.py) ---
    # Lifetime of the SESSION cookie minted in exchange for a link token. A backstop only:
    # the real rule is "valid until the incident is closed", which is enforced per request
    # against the incident itself — this just bounds a tab left open after that, and bounds
    # the damage if a phone with a live session is lost. The station's MINTING key is not a
    # setting: it lives on the deployment_config row (incident_link_key), admin-rotatable.
    incident_link_session_ttl: timedelta = timedelta(hours=12)
    # Lifetime of the Stations-Terminal DEVICE cookie (auth/cookies · TERMINAL_COOKIE) — the
    # enrollment, not a session. A backstop like the TTL above: the real lever is rotating
    # `terminal_link_key`, which ends every enrolled device on its next request. A year keeps
    # «enrolled once» true in practice; browsers cap cookies at ~400 days anyway.
    terminal_device_ttl: timedelta = timedelta(days=365)

    # --- Deployment-admin auth (separate from the incident editor role) ---
    # A shared secret unlocks the /admin UI and the admin-write API/CLI (config,
    # branding, system, user CRUD, geodata/objects). Empty = admin surface is DISABLED
    # (fail-closed): every admin endpoint returns 403 until ADMIN_SECRET is configured.
    # It NEVER falls back to the editor PIN. Generate with `openssl rand -hex 24`.
    admin_secret: str = ""
    admin_session_expire_minutes: int = 240  # 4h admin-session cookie

    @field_validator("admin_secret", mode="before")
    @classmethod
    def _admin_secret(cls, v: str | None) -> str:
        v = (v or "").strip()
        if v and len(v) < 16:
            raise ValueError("ADMIN_SECRET must be at least 16 characters when set (openssl rand -hex 24).")
        return v

    @property
    def cookie_secure(self) -> bool:
        # Secure cookies follow production, but a self-hoster serving over plain HTTP on a
        # trusted LAN (no domain/TLS) can force them off so login still works: COOKIE_SECURE=false.
        override = os.getenv("COOKIE_SECURE")
        if override is not None and override.strip() != "":
            return override.strip().lower() in {"1", "true", "yes", "on"}
        return is_production()

    # --- Seeding ---
    seed_database: bool = True
    seed_users_file: str = "app/seed_users.json"
    # PIN for the seeded accounts. MANDATORY in production: the shipped seed file carries
    # `fu` / 000000 / role editor, and SEED_DATABASE defaults to true, so without this a
    # public deployment came up with an internet-facing editor whose PIN is printed in the
    # README. Same rule as kp-rueck's ADMIN_SEED_PASSWORD — boot fails loudly rather than
    # quietly creating a weak account. In development the seed file's own PIN is used.
    seed_pin: str = ""
    # In dev, create tables from models on startup (prod relies on Alembic migrations).
    dev_create_all: bool = True

    # --- SPA serving (single service in prod) ---
    spa_dir: str = "../dist"

    # --- Object storage ---
    media_storage_dir: str = "data/storage"

    # --- Request body size caps (reject early with 413; protect the single instance) ---
    # Must stay above the media endpoint's per-file cap (media.py MAX_UPLOAD_BYTES, 100 MB)
    # plus multipart overhead, or imported voice memos die in the middleware instead.
    max_upload_mb: int = 110  # multipart file uploads (media, plans, reference data)
    max_json_body_mb: int = 8  # JSON bodies (workspace blob, details, etc.)

    # --- Objektplan-Pull (optional: fetch Modul-PDFs from a snapshot store) ---
    # The deployment PULLS its object plans from an S3-compatible bucket instead of having
    # them pushed in with the deployment ADMIN_SECRET, so the system that maintains the plan
    # library never holds a credential for this one. Any S3-compatible store works (MinIO,
    # Backblaze B2, a hosted bucket, AWS itself) — endpoint, bucket and prefix are all env,
    # nothing about a provider is compiled in. Path-style addressing (`<endpoint>/<bucket>/<key>`),
    # which every S3-compatible implementation accepts. Read-only credentials are enough.
    # Fail-closed: any of endpoint/bucket/key/secret empty → no job is scheduled and the
    # pull never runs. See app/plans.py and docs/objektplaene-architecture.md.
    plans_s3_endpoint: str = ""  # e.g. https://s3.example.org (scheme + host, no bucket)
    plans_s3_bucket: str = ""
    plans_s3_prefix: str = ""  # optional key prefix inside the bucket, e.g. "kp-front/"
    # Signing region. S3-compatible services differ: some want a real region, some a fixed
    # literal, some ignore it. Whatever your provider documents goes here verbatim.
    plans_s3_region: str = "us-east-1"
    plans_s3_access_key_id: str = ""
    plans_s3_secret_access_key: str = ""
    # How often to re-read the index. Cheap: one small GET unless a checksum actually changed.
    plans_pull_interval_minutes: int = 60

    # --- Divera (Phase 3) ---
    divera_access_key: str = ""
    # Optional second accesskey used ONLY for the personnel/Mannschaft pull. It must belong to a
    # Divera user whose read scope includes members' Qualifikationen (the alarm accesskey above
    # typically does NOT — its consumer objects return empty `qualifications`). When set, the
    # roster sync derives each member's Dienstgrad from their rank qualifications. Falls back to
    # divera_access_key when empty (→ no rank derivation, names only).
    divera_personnel_access_key: str = ""
    divera_api_url: str = "https://app.divera247.com/api/v2"
    divera_poll_interval_seconds: int = 120
    # Alarms one poll takes in that the pool does not hold yet, the one that should open and then the
    # newest; the rest come with the next polls.
    divera_poll_max_alarms: int = 50
    divera_webhook_secret: str = ""

    # --- Generic alarm intake (POST /api/alarms, non-Divera alerting systems) ---
    # Fail-closed: unset → the endpoint answers 403. Setting the secret IS the opt-in.
    alarm_webhook_secret: str = ""
    # An Einsatz opened by hand goes to KP Rück's alarm intake (app/kp_rueck_send.py). The URL is that
    # endpoint in full (https://<kp-rueck>/api/alarms), the secret KP Rück's own alarm webhook
    # secret. Both empty = nothing is sent; one alone too, with a warning in the log.
    kp_rueck_alarm_url: str = ""
    kp_rueck_alarm_secret: str = ""

    # The live link (app/kp_rueck_link.py, docs/LIVE-LINK.md): a connected Einsatz and its card in KP
    # Rück follow each other. The value is the link's own secret, the same as KP_FRONT_LINK in KP
    # Rück, and the switch. Off until set: names and the Rapport travel with it.
    kp_rueck_link: str = ""

    @model_validator(mode="after")
    def _kp_rueck_pair(self) -> "Settings":
        """A half or unusable pair switches the sending off with a warning. It never stops the start:
        this app carries alarms. https, because the secret and the Einsatz travel to that address;
        plain http only to this machine (a test)."""
        url, secret = self.kp_rueck_alarm_url.strip(), self.kp_rueck_alarm_secret.strip()
        problem = None
        if bool(url) != bool(secret):
            problem = f"{'KP_RUECK_ALARM_SECRET' if url else 'KP_RUECK_ALARM_URL'} is missing"
        elif url and not _safe_target(url):
            problem = "KP_RUECK_ALARM_URL is no https address"
        if problem:
            logger.warning("No Einsatz goes to KP Rück: %s", problem)
            url = secret = ""
        self.kp_rueck_alarm_url, self.kp_rueck_alarm_secret = url, secret
        key = self.kp_rueck_link.strip()
        problem = live_link.key_problem(key, self.alarm_webhook_secret.strip(), secret)
        if problem:
            logger.warning("The live link to KP Rück is off: KP_RUECK_LINK – %s", problem)
        self.kp_rueck_link = "" if problem or key.casefold() == "false" else key
        return self

    # Public origin of this deployment (e.g. https://front.example.org) — used to compose
    # absolute links in outbound webhooks (capture URL on the alarm slip). Empty = links omitted.
    public_url: str = ""
    # Auto-archive sweep cadence (the day thresholds themselves are deployment config:
    # alarms.autoArchiveDays for untouched auto-opened incidents, alarms.staleIncidentDays
    # for the ones that were worked on and never closed).
    auto_archive_check_seconds: int = 3600

    # --- Station print relay ---
    # Shared secret for the on-site print agent (kp-rueck's `tools/print-agent/`,
    # published as `kp-print-agent`; see tools/PRINT-AGENT.md) that polls
    # /api/print-agent/* and prints queued Einsatzrapport-PDFs on the station printer.
    # Fail-closed: unset → agent endpoints answer 403 and the app never shows the
    # «An Stationsdrucker» button. Generate with `openssl rand -hex 24`.
    print_agent_secret: str = ""

    # --- Nightly encrypted off-site backup (app/offsite_backup.py, docs/DEPLOYMENT.md §6) ---
    # Off while all six are empty; a half-set group stops the start. The Entra app may open the one
    # folder only, and this server holds the PUBLIC key only: it cannot read its own backups.
    offsite_backup_tenant_id: str = ""
    offsite_backup_client_id: str = ""
    offsite_backup_client_secret: str = ""
    offsite_backup_drive_id: str = ""
    offsite_backup_folder_id: str = ""
    offsite_backup_age_recipient: str = ""

    @model_validator(mode="after")
    def _offsite_backup_complete(self) -> "Settings":
        names = [name for name in type(self).model_fields if name.startswith("offsite_backup_")]
        empty = [name.upper() for name in names if not getattr(self, name).strip()]
        if empty and len(empty) < len(names):
            raise ValueError(f"The off-site backup is half set. Missing: {', '.join(empty)}.")
        if not empty and not PUBLIC_KEY.fullmatch(self.offsite_backup_age_recipient):
            # the value is not repeated: it could be the private key
            raise ValueError("OFFSITE_BACKUP_AGE_RECIPIENT must be a public age key (age1…).")
        return self

    # Dead-man's-switch: if set to a healthchecks.io / cron-monitor ping URL, a 60 s scheduler
    # job GETs it — the monitor alerts if the pings ever stop (app/scheduler silently dead).
    # Unset → the unconditionally registered job returns without making a request.
    healthcheck_ping_url: str = ""

    # --- Public demo auto-reset (DEMO ONLY) ---
    # If > 0, an in-process scheduler job wipes + reseeds the synthetic Musterdorf incident/roster
    # on this cadence (7200 = every 2 h), so the public demo self-cleans reliably regardless of
    # GitHub Actions cron delays/skips. DESTRUCTIVE — it wipes ALL incidents and roster rows — so
    # it is fail-closed twice: unset/0 means no job, and demo_reset.reset separately requires
    # KP_DEMO_RESET=1 before opening a DB session. A real station must never set any of them.
    # The GitHub demo-reset workflow (by hand) handles the static config/geodata/objects reload.
    # Setting either one also makes this box the public demo (`is_public_demo`): it resets on every
    # boot and goes quiet when unused so Railway can put it to sleep (app/demo_sleep).
    demo_reset_seconds: int = 0
    # Preferred over demo_reset_seconds: a crontab expression (Europe/Zurich) for the timed hard
    # reset, e.g. "0 0 * * *" = every night at 00:00. On top of the reset on every boot; it fires
    # only while the demo is in use. When set, it wins over demo_reset_seconds. Same
    # fail-closed contract: empty → no in-process reset job. A real station must never set either.
    demo_reset_cron: str = ""

    # --- Objektplan publish guard ---
    # When on, `PUT /api/objects/{id}/plans/{module}` REFUSES an upload that does not declare
    # the SHA-256 of the bytes it carries (and refuses a declared digest that doesn't match).
    #
    # ⚠️ This is a wrong-TREE guard, and it is deliberately server-side. The pin in
    # `objects.manifest.json` cannot catch the failure it was written for: a stale checkout
    # carries a stale manifest AND a stale CLI, so neither the digest nor the code that checks
    # it exists in the tree doing the publishing. Twice now the public demo went back to its
    # generated placeholder sheets — and to a Modul 6 retired the day before — because a reset
    # ran from an old checkout against the live deployment. The only participant that is never
    # stale is the server, so the door says no.
    #
    # `None` = auto: ON for the public demo (which is the deployment that keeps getting
    # published to from old trees — DEMO_RESET_CRON/DEMO_RESET_SECONDS is what makes a box the
    # demo), OFF everywhere else, so a self-hoster running last year's CLI against this year's
    # server is not locked out by a flag they never set. `true`/`false` forces it either way.
    require_plan_digest: bool | None = None

    # --- Traccar (Phase 6) ---
    traccar_url: str = ""
    traccar_email: str = ""
    traccar_password: str = ""
    # Dev/testing: serve injected fake fleet positions instead of a real Traccar server
    # (POST /api/traccar/fake, driven by `python -m app.fake_scenario`). Fail-closed: off
    # by default, and injecting additionally requires ALARM_WEBHOOK_SECRET. Never set in
    # a field deployment — the map would show the fake fleet instead of the real one.
    traccar_fake: bool = False

    # --- Speech-to-text (player drafts) ---
    # One OpenAI-compatible adapter: POST {stt_base_url}/v1/audio/transcriptions covers
    # OpenAI (https://api.openai.com), Groq (https://api.groq.com/openai), and self-hosted
    # faster-whisper servers — base URL WITHOUT the /v1 suffix. Fail-closed: empty base URL
    # → no Transkribieren button, endpoints 503. Audio leaves the instance only when a
    # base URL is configured; the key is optional (self-hosted servers need none).
    stt_base_url: str = ""
    stt_api_key: str = ""
    stt_model: str = "whisper-large-v3-turbo"
    stt_language: str = "de"

    # CARTO raster basemaps require a browser key (`?key=…`). It is public by design and
    # should be restricted to this deployment's domains in CARTO; keeping it in env/the
    # encrypted credential store still prevents it from being committed or baked into images.
    carto_api_key: str = ""

    # Extra tile HOSTS the server-rendered Rapport may fetch a basemap from, comma-separated
    # (e.g. "tiles.example.ch"). The three providers the app itself offers are built in
    # (app/kroki.py · _TILE_PROVIDER_HOSTS); this is the escape hatch for a station running its
    # own tile server. ⚠️ Env only — the tile template arrives in a caller's request body, so
    # who may add a destination has to be whoever runs the deployment, not whoever is logged in.
    report_tile_hosts: str = ""

    # --- Web Push (killed-app alarms: Atemschutz überfällig + Wiedervorlagen) ---
    # Filesystem-mounted Google service account for native FCM HTTP v1.
    fcm_service_account_file: str = ""
    # Generate a VAPID pair once per deployment (see .env.example); push is silently
    # disabled while unset — the in-app tone/notification path keeps working regardless.
    vapid_private_key: str = ""
    vapid_public_key: str = ""
    vapid_subject: str = "mailto:kp-front@localhost"
    push_check_seconds: int = 30
    push_renotify_seconds: int = 120

    # Extra Web-Push service HOSTS the alarm sender may POST an endpoint to, comma-separated
    # (e.g. "push.mystation.ch"). The four major browser push services are built in
    # (app/push.py · _PUSH_SERVICE_HOSTS); this is the escape hatch for a station running its own
    # push service. Matched as host suffixes, like the built-ins. ⚠️ Env only — the endpoint
    # arrives in a caller's request body, so who may add a destination has to be whoever runs the
    # deployment, not whoever is logged in (SEC-09).
    push_extra_hosts: str = ""

    # --- Weather / wind ---
    # Provider order: "meteoswiss" (nearest SMN station, primary) or "open-meteo"
    # (point-based, fallback). The non-default provider is always tried as fallback.
    weather_provider: str = "meteoswiss"
    weather_cache_ttl_seconds: int = 600  # 10 min — observations refresh ~every 10 min
    # MeteoSwiss OGD (data.geo.admin.ch) — VQHA80 carries all current params per station,
    # joined to the SMN station metadata (which already exposes WGS84 station coords).
    meteoswiss_vqha80_url: str = "https://data.geo.admin.ch/ch.meteoschweiz.messwerte-aktuell/VQHA80.csv"
    meteoswiss_stations_url: str = "https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/ogd-smn_meta_stations.csv"
    # Open-Meteo current-conditions endpoint (no key required).
    open_meteo_url: str = "https://api.open-meteo.com/v1/forecast"
    # The Karte's weather LAYER (app/weather_layer): MeteoSwiss precipitation radar every 5 min.
    # Open federal data, no key. The source covers Switzerland only, so a station elsewhere – or
    # one whose IT forbids outbound traffic – sets WEATHER_LAYER_ENABLED=false: nothing is
    # scheduled or fetched, and the Ebenen offer no «Niederschlag». (The wind reading above is
    # separate and unaffected.) Same switch as kp-rueck's WEATHER_ENABLED.
    weather_layer_enabled: bool = True

    # --- Geocoder (swisstopo), biased to the brigade's region ---
    # The bias is normally supplied per-deployment via the DeploymentConfig singleton
    # (map.geocoder.defaultLocality / .bboxLv95); these settings are the fallback when no
    # config is present. Empty = unbiased national search (neutral fresh/public build).
    geocoder_url: str = "https://api3.geo.admin.ch/rest/services/api/SearchServer"
    # Appended to bare street addresses (no postal code) so they resolve locally.
    geocoder_default_locality: str = ""
    # LV95 (EPSG:2056) bbox "minE,minN,maxE,maxN" used to rank local results first.
    geocoder_bbox_lv95: str = ""

    # --- Overpass (OSM building outlines behind the «Umrisse» surface) ---
    # Comma-separated, https only, raced fastest-first. These are PUBLIC mirrors: the query
    # is a bounding box around the incident, so it leaves the station. Point this at your own
    # Overpass instance to keep it in-house, or set it empty to switch the surface off.
    # An OSRM server for the way from the Magazin to the Einsatzort on the wall monitor
    # (app/routing.py). Empty = no route. It receives the two coordinates of each alarm.
    routing_url: str = ""
    # Where the station's own monitoring says whether alarms still get through (app/alarm_path.py), for
    # the wall monitor. Empty = the monitor says nothing about it.
    alarm_status_url: str = ""

    # Called by the backend, never by the browser — see app/overpass.py for why that matters.
    # The default list is the one the browser used to race, unchanged — moving it behind the
    # proxy is one change, trimming the mirror set is another. The third mirror is hosted in
    # Russia; a station that would rather not send incident bounding boxes there overrides
    # this with the first two, and now can, in one place.
    overpass_mirrors: str = ",".join(
        (
            "https://overpass.kumi.systems/api/interpreter",
            "https://overpass-api.de/api/interpreter",
            "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
        )
    )

    # --- «Karte & Objekte»: every building of a station object (app/object_footprints) ---
    # Asked by the scheduler once per object coordinate, never per view and never by the
    # browser: swisstopo's base vector tiles for the use area (school, hospital …) and the open
    # cadastral survey (amtliche Vermessung) over geodienste.ch for the building footprints; the
    # parcel comes from the geocoder's own host. What leaves the station is the coordinate of a
    # station object, never an incident's. Either one empty = off (the viewer then draws the OSM
    # building an object's point lies in, as before).
    footprint_area_tiles: str = "https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0"
    footprint_buildings_wfs: str = "https://geodienste.ch/db/av_0/deu"
    # «Unterirdische Bauten» (app/underground): every underground building and tunnel of the
    # Einsatzgebiet (config map.serviceArea, else the municipality at the map centre, plus the
    # station's objects' surroundings) from the same open survey WFS, asked weekly by the scheduler
    # and served as one file to the Karte's Ebenen. Empty = off.
    underground_wfs: str = "https://geodienste.ch/db/av_0/deu"
    # The Einsatzgebiet's houses (app/houses): one cadastral footprint per house (``ms:LCSF``,
    # ``Art = Gebaeude``) over the same area and the same open survey WFS, asked weekly by the
    # scheduler; a building tap in the Karte selects the house under the finger, not OSM's block of
    # terraced houses. Empty = off (the Karte then taps the OSM outlines, as before).
    houses_wfs: str = "https://geodienste.ch/db/av_0/deu"

    # --- Visit statistics (PUBLIC DEMO ONLY; see app/visits.py) ---
    # Counts landing-page visits, demo visits and coarse demo feature usage into two aggregate
    # tables. OFF by default and that is a hard requirement, not a default: stations run this
    # exact code, and analytics must never be silently on for somebody else's Wehr. Only the
    # demo's Railway project sets VISIT_STATS=true. No cookies, no per-hit rows, no geo, no
    # third party — PRIVACY.md § «Counting visitors without recognising them» has the whole story.
    visit_stats: bool = False

    # Expose the OpenAPI docs (/docs, /redoc, /openapi.json) in production. Off by default —
    # the API has no public surface beyond the same-origin SPA — but a self-hoster can turn it
    # on for integration work. Dev always exposes them regardless of this flag.
    expose_api_docs: bool = False

    @field_validator(
        # The optional typed overrides a deployer plausibly leaves empty: compose passes every
        # listed variable through, unset ones as "", and Railway or `docker run -e X=` do the same.
        "trusted_forwarded_hops",
        "seed_database",
        "dev_create_all",
        "max_upload_mb",
        "plans_pull_interval_minutes",
        "demo_reset_seconds",
        "require_plan_digest",
        "traccar_fake",
        "weather_layer_enabled",
        "visit_stats",
        "expose_api_docs",
        mode="before",
    )
    @classmethod
    def _blank_is_default(cls, v: object, info: ValidationInfo) -> object:
        """An empty value means the field's default (docs/CONFIGURATION.md), not a crash at start.
        Only these fields: a blank anywhere else still fails, and so does a malformed value here
        (``MAX_UPLOAD_MB=abc``)."""
        if isinstance(v, str) and v.strip() == "" and info.field_name:
            return cls.model_fields[info.field_name].default
        return v

    @property
    def is_production(self) -> bool:
        return is_production()

    @property
    def build(self) -> dict[str, str]:
        """Which build this process IS — release, commit and build moment.

        One place, so /health, /ready and the admin System tab cannot disagree. `commit` stays
        a string ('dev' when unknown) because the admin UI slices it; `built_at` is empty
        rather than absent for the same reason. Railway's own env var is the fallback so
        existing deploys keep reporting a commit without a rebuild.
        """
        sha = (self.git_sha or os.getenv("RAILWAY_GIT_COMMIT_SHA") or "").strip()
        return {
            "release": self.version,
            "commit": sha or "dev",
            "built_at": self.build_time.strip(),
        }

    @property
    def api_docs_enabled(self) -> bool:
        """Show OpenAPI docs in dev always; in production only when EXPOSE_API_DOCS=true."""
        return (not is_production()) or self.expose_api_docs

    @property
    def is_public_demo(self) -> bool:
        """This box resets itself on a timer — i.e. it is the public demo, not a station.

        Read off the in-process reset schedule rather than off `identity.demoMode`: demoMode
        lives in `deployment_config`, which is exactly what a stale publish overwrites, so a
        guard keyed on it would be switched off by the event it exists to stop.
        """
        return bool(self.demo_reset_cron.strip() or self.demo_reset_seconds > 0)

    @property
    def plan_digest_required(self) -> bool:
        """Whether a plan upload has to declare its own SHA-256 (see `require_plan_digest`)."""
        return self.is_public_demo if self.require_plan_digest is None else self.require_plan_digest


settings = Settings()
