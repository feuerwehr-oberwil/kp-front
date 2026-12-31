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
import tempfile
import zipfile
from collections.abc import Callable
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = "ch.kpfront.app"
EXTENSIONS = {f"{APP}.widgets", f"{APP}.share", f"{APP}.notify"}
GROUP = f"group.{APP}"
# What Firebase needs to start and to give a push token (GoogleService-Info.plist).
FIREBASE = {"API_KEY": r"A[\w-]{38}", "GCM_SENDER_ID": r"\d+", "GOOGLE_APP_ID": r"1:\d+:ios:[0-9a-f]+", "PROJECT_ID": r".+"}
Allowed = Callable[[str], dict | None]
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
    expect(app.get("FirebaseAppDelegateProxyEnabled") is False and app.get("FirebaseMessagingAutoInitEnabled") is False, "Firebase would start by itself")
    expect("PrivacyInfo.xcprivacy" in files, "no privacy manifest in the app")
    return f"ios-{version}+{build}"


def written(files: dict[str, bytes]) -> Allowed:
    """What each part (folder in App.app, "" = the app) says its signature allows; None = not signed. ⚠️ It only reads:
    whether the signature is a real one, `signature` says."""

    def allowed(folder: str) -> dict | None:
        info = plistlib.loads(files[f"{folder}/Info.plist".lstrip("/")])
        program = files.get(f"{folder}/{info.get('CFBundleExecutable')}".lstrip("/"), b"")
        at = program.find(b"\xfa\xde\x71\x71")
        return None if at < 0 else plistlib.loads(program[at + 8 : at + int.from_bytes(program[at + 4 : at + 8], "big")])

    return allowed


def signature(path: Path, upload: bool) -> tuple[str, Allowed | None]:
    """Apple's own check of the signature and what it allows. Only a Mac can do it: anywhere else «not checked»."""
    if sys.platform != "darwin":
        return "NOT CHECKED, only a Mac can", None
    with tempfile.TemporaryDirectory() as folder:
        app = path / "Products/Applications/App.app"
        if upload:
            subprocess.run(["ditto", "-x", "-k", path, folder], check=True)
            app = Path(folder) / "Payload/App.app"
        parts = {"": app, **{f"PlugIns/{p.name}": p for p in (app / "PlugIns").glob("*.appex")}}
        said = {}
        for name, part in parts.items():
            out = subprocess.run(["codesign", "-d", "--entitlements", "-", "--xml", part], capture_output=True).stdout
            said[name] = plistlib.loads(out) if out.strip() else None
        if not upload and said[""] is None:
            return "none, a test build", said.get
        good = subprocess.run(["codesign", "--verify", "--deep", "--strict", app], capture_output=True, text=True)
        expect(good.returncode == 0, f"the signature is broken: {good.stderr.strip()}")
        return "checked by codesign", said.get


def check_crew(files: dict[str, bytes], upload: bool, allowed: Allowed | None = None) -> str:
    """The crew alarm (docs/native-app.md · Crew alarm on the iPhone), and in words what this build has of it. An archive
    can be unsigned and without the Firebase file; what goes to the store cannot."""
    allowed = allowed or written(files)
    level = plistlib.loads(files["Info.plist"]).get("KPAlarm", "")
    if not level:
        return "none (KP_ALARM is empty)"
    expect(level in ("-push", "-critical"), f"KP_ALARM is {level}, neither -push nor -critical")
    # the sources are tested by scripts/crew-sounds.test.mjs
    tones = {f.name: f.read_bytes() for f in (ROOT / "src/assets/crew-sounds").glob("*.wav")}
    wrong = [name for name, sound in tones.items() if files.get(name) != sound]
    expect(tones and not wrong, f"alarm sounds are missing or not those of src/assets/crew-sounds: {', '.join(sorted(wrong))}")
    parts = {plistlib.loads(data)["CFBundleIdentifier"]: (name.rpartition("/")[0], plistlib.loads(data)) for name, data in files.items() if re.fullmatch(r"PlugIns/[^/]+\.appex/Info\.plist", name)}
    if notify := parts.get(f"{APP}.notify"):
        expect(notify[1].get("KPAlarm") == level, "the notification extension has another KP_ALARM than the app")

    firebase = files.get("GoogleService-Info.plist")
    if firebase:
        said = plistlib.loads(firebase)
        expect(said.get("BUNDLE_ID") == APP, f"GoogleService-Info.plist is not for {APP}")
        # only the names: the values stay out of the log
        bad = [key for key, form in FIREBASE.items() if not re.fullmatch(form, str(said.get(key, "")))]
        expect(not bad, f"GoogleService-Info.plist: {', '.join(bad)} is missing or no real value")
    elif upload:
        expect(False, "the Firebase file GoogleService-Info.plist is missing: no phone would ring")

    app = allowed("")
    if app is None:
        expect(not upload, "the app has no signed entitlements")
    else:
        expect(app.get("aps-environment") == "production" or (not upload and "aps-environment" in app), "the signature has no push for the store (aps-environment)")
        expect(app.get("com.apple.developer.usernotifications.time-sensitive") is True, "the signature has no time-sensitive notices")
        expect((app.get("com.apple.developer.usernotifications.critical-alerts") is True) == (level == "-critical"), f"critical alerts in the signature do not fit KP_ALARM {level}")
        expect(GROUP in app.get("com.apple.security.application-groups", []), f"the app's signature lacks {GROUP}")
        for name in ("share", "notify"):
            own = allowed(parts[f"{APP}.{name}"][0]) or {} if f"{APP}.{name}" in parts else {}
            expect(GROUP in own.get("com.apple.security.application-groups", []), f"the signature of the {name} extension lacks {GROUP}")
    return f"{'critical' if level == '-critical' else 'time-sensitive'}, {'with Firebase' if firebase else 'WITHOUT the Firebase file, so no push'}"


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
    signed, allowed = signature(path, upload)
    crew = check_crew(files, upload, allowed)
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
    print(f"  crew alarm: {crew}")
    print(f"  signature: {signed}")
    mark = "?" if upload and allowed is None else "✓"
    print(f"{mark} {version} · {path.name} · {sum(map(len, files.values())) / 1e6:.1f} MB unpacked")
    if mark == "?":
        print("  not ready for the upload: check it on the Mac that signed it")
    if not upload:
        print(f"  not for the upload{'' if store else '; Apple’s number is not in src/native/storePage.ts yet'}")


if __name__ == "__main__":
    main()
