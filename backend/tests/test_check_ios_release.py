"""What the store build of the iPhone app must have of the crew alarm (scripts/check-ios-release.py)."""

import importlib.util
import plistlib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check-ios-release.py"

pytestmark = pytest.mark.skipif(not SCRIPT.exists(), reason="repo root not available (running from the image)")

GROUP = {"com.apple.security.application-groups": ["group.ch.kpfront.app"]}
PUSH = {**GROUP, "aps-environment": "production", "com.apple.developer.usernotifications.time-sensitive": True}
CRITICAL = {**PUSH, "com.apple.developer.usernotifications.critical-alerts": True}


@pytest.fixture
def check(monkeypatch):
    spec = importlib.util.spec_from_file_location("check_ios_release", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    def run(files: dict[str, bytes], upload: bool = True) -> list[str]:
        monkeypatch.setattr(module, "problems", [])
        module.check_crew(files, upload)
        return module.problems

    return run


def program(allowed: dict | None) -> bytes:
    if allowed is None:
        return b"\xcf\xfa\xed\xfe code"
    text = plistlib.dumps(allowed)
    return b"\xcf\xfa\xed\xfe code \xfa\xde\x71\x71" + (len(text) + 8).to_bytes(4, "big") + text + b"\x00more"


def build(
    level: str = "-push", app: dict | None = PUSH, notify: dict | None = GROUP, **changes: bytes | None
) -> dict[str, bytes]:
    files = {
        "Info.plist": plistlib.dumps({"KPAlarm": level}),
        "App": program(app),
        "GoogleService-Info.plist": plistlib.dumps({"BUNDLE_ID": "ch.kpfront.app"}),
    }
    for name, allowed in {"share": GROUP, "notify": notify}.items():
        files[f"PlugIns/{name}.appex/Info.plist"] = plistlib.dumps(
            {"CFBundleIdentifier": f"ch.kpfront.app.{name}", "CFBundleExecutable": name, "KPAlarm": level}
        )
        files[f"PlugIns/{name}.appex/{name}"] = program(allowed)
    files |= {f.name: b"" for f in (ROOT / "src/assets/crew-sounds").glob("*.wav")}
    return {name: data for name, data in (files | changes).items() if data is not None}


def test_complete_builds_pass(check):
    assert check(build()) == []
    assert check(build("-critical", CRITICAL)) == []
    assert check(build("", app=GROUP, **{"GoogleService-Info.plist": None})) == [], (
        "a store build without the crew alarm"
    )


def test_an_unsigned_archive_can_be_checked(check):
    unsigned = build(app=None, notify=None, **{"GoogleService-Info.plist": None})
    assert check(unsigned, upload=False) == []
    assert len(check(unsigned)) == 2


@pytest.mark.parametrize(
    ("files", "problem"),
    [
        (build(**{"GoogleService-Info.plist": None}), "Firebase"),
        (build(**{"GoogleService-Info.plist": plistlib.dumps({"BUNDLE_ID": "ch.other"})}), "not for ch.kpfront.app"),
        (build(**{"horn.wav": None}), "horn.wav"),
        (build(app=PUSH | {"aps-environment": "development"}), "aps-environment"),
        (build(app=GROUP | {"aps-environment": "production"}), "time-sensitive"),
        (build("-critical"), "critical alerts"),
        (build(app=CRITICAL), "critical alerts"),
        (build(notify={}), "notify extension"),
    ],
)
def test_what_is_missing_is_named(check, files, problem):
    [found] = check(files)
    assert problem in found
