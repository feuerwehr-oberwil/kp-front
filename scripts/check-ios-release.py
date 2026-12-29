#!/usr/bin/env python3
"""Checks the built iPhone and iPad app before anybody uploads it (`just native-release-ios` ends here).

    python3 scripts/check-ios-release.py [App.ipa | App.xcarchive]

It reads the built files, not the sources: what Xcode merges and what slips into the bundle shows only
there. Only App.ipa carries the signature of the store: Xcode signs an archive for development first."""

import json
import plistlib
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = "ch.kpfront.app"
EXTENSIONS = {f"{APP}.widgets", f"{APP}.share", f"{APP}.notify"}
LANGUAGES = ("de", "en", "fr", "it")
# Each has its reason in docs/native-app.md and its words in ios/App/App/InfoPlist.xcstrings.
ASKED = {
    "NSAlarmKitUsageDescription",
    "NSCameraUsageDescription",
    "NSFaceIDUsageDescription",
    "NSLocationAlwaysAndWhenInUseUsageDescription",
    "NSLocationWhenInUseUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSSpeechRecognitionUsageDescription",
}
# What a library or a merge must not bring in: each needs an answer in App Store Connect first.
FORBIDDEN = {"UIBackgroundModes", "NSAppTransportSecurity", "NSUserTrackingUsageDescription"}

problems: list[str] = []


def expect(ok: object, problem: str) -> None:
    if not ok:
        problems.append(problem)


def bundle(path: Path) -> dict[str, bytes]:
    """Every file of App.app by its path inside it."""
    if path.suffix == ".ipa":
        with zipfile.ZipFile(path) as z:
            return {n.removeprefix("Payload/App.app/"): z.read(n) for n in z.namelist() if n.startswith("Payload/App.app/") and not n.endswith("/")}
    app = path / "Products/Applications/App.app"
    return {str(f.relative_to(app)): f.read_bytes() for f in app.rglob("*") if f.is_file()}


def check_plists(files: dict[str, bytes]) -> str:
    """Their problems, and the version as the web code names it."""
    app = plistlib.loads(files["Info.plist"])
    version, build = app["CFBundleShortVersionString"], app["CFBundleVersion"]
    expect(app["CFBundleIdentifier"] == APP, f"the app is {app['CFBundleIdentifier']}, not {APP}")
    expect(re.fullmatch(r"\d+\.\d+\.\d+", version) and build.isdigit(), f"version {version} ({build}): three numbers and one build number")
    asked = {key for key in app if key.endswith("UsageDescription")}
    expect(asked == ASKED, f"permission texts: {', '.join(sorted(asked ^ ASKED))} is new or missing")
    expect(not FORBIDDEN & app.keys(), f"Info.plist has {', '.join(sorted(FORBIDDEN & app.keys()))}")
    expect(app.get("ITSAppUsesNonExemptEncryption") is False, "Info.plist does not answer the question about encryption")
    expect(not app.get("CAPACITOR_DEBUG"), "the web view can be inspected (CAPACITOR_DEBUG)")
    for language in LANGUAGES:
        words = plistlib.loads(files.get(f"{language}.lproj/InfoPlist.strings", plistlib.dumps({})))
        expect(ASKED <= words.keys(), f"permission texts are missing in {language}")

    inside = {name: plistlib.loads(data) for name, data in files.items() if re.fullmatch(r"PlugIns/[^/]+\.appex/Info\.plist", name)}
    expect({p["CFBundleIdentifier"] for p in inside.values()} == EXTENSIONS, "the widget, the share or the notification extension is missing")
    for name, part in inside.items():
        expect((part["CFBundleShortVersionString"], part["CFBundleVersion"]) == (version, build), f"{name}: not version {version} ({build})")
    # the crew alarm (docs/native-app.md · Crew alarm)
    expect("pager.wav" in files, "the alarm's sound pager.wav is missing: iOS would play its short default")
    expect(app.get("KPAlarm") in ("-push", "-critical"), "no push: KP_ALARM is empty")
    expect(app.get("FirebaseAppDelegateProxyEnabled") is False and app.get("FirebaseMessagingAutoInitEnabled") is False, "Firebase would start by itself")
    expect("PrivacyInfo.xcprivacy" in files, "no privacy manifest in the app")
    return f"ios-{version}+{build}"


def check_web(files: dict[str, bytes], version: str) -> None:
    web = {name.removeprefix("public/"): data for name, data in files.items() if name.startswith("public/")}
    expect("index.html" in web, "no web code inside")
    page = web.get("index.html", b"").decode()
    mark = re.search(r'name="kp-build" content="([^"@]+)@[^"@]+@([^"]+)"', page)
    commit = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, cwd=ROOT).stdout.strip()
    expect(mark and mark[2] == version, f"the web code inside says {mark and mark[2]}, the app {version}: build it again")
    expect(mark and commit.startswith(mark[1]), f"the web code inside is from {mark and mark[1]}, the checkout is at {commit[:9]}")
    expect('http-equiv="Content-Security-Policy"' in page, "the page has no policy of its own")
    expect(not [n for n in web if n.endswith((".map", ".gz", ".br"))], "source maps or compressed twins inside")
    expect(b"react" in web.get("licenses.txt", b""), "the list of licences is missing")
    config = json.loads(files["capacitor.config.json"])
    expect("server" not in config, "capacitor.config.json names a server")
    expect(config.get("ios", {}).get("loggingBehavior") == "none", "the web view logs")


def main() -> None:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "ios/build/release/App.ipa"
    if not path.exists():
        sys.exit(f"{path} missing (docs/native-release.md)")
    files = bundle(path)
    version = check_plists(files)
    check_web(files, version)

    upload = path.suffix == ".ipa"
    store = any(re.search(rb"apps\.apple\.com/ch/app/id\d+", data) for name, data in files.items() if name.startswith("public/assets/") and name.endswith(".js"))
    if upload:
        profile = files.get("embedded.mobileprovision", b"")
        expect(re.search(rb"get-task-allow</key>\s*<false/>", profile), "not signed for the store")
        expect(not re.search(rb"<key>Provision(edDevices|sAllDevices)</key>", profile), "signed for chosen devices, not for the store")
        expect(store, "the way to the App Store is missing: put Apple's number into src/native/storePage.ts · APPLE_ID")

    for problem in problems:
        print(f"✗ {problem}")
    if problems:
        sys.exit(1)
    level = {"-push": "time-sensitive", "-critical": "critical"}[plistlib.loads(files["Info.plist"])["KPAlarm"]]
    print(f"  crew alarm: {level}, {'with' if 'GoogleService-Info.plist' in files else 'WITHOUT the Firebase file, so no push'}")
    print(f"✓ {version} · {path.name} · {sum(map(len, files.values())) / 1e6:.1f} MB unpacked")
    if not upload:
        print(f"  not for the upload{'' if store else '; Apple’s number is not in src/native/storePage.ts yet'}")


main()
