#!/usr/bin/env python3
"""Checks the signed Android release before anybody uploads it (`just native-release` ends here).

    python3 scripts/check-android-release.py [app-release.aab app-release.apk]

It reads the built files, not the sources: what a library adds to the merged manifest or what slips
into the assets shows only there. Needs the Android build tools (ANDROID_HOME)."""

import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path

OUTPUTS = Path(__file__).resolve().parent.parent / "android/app/build/outputs"

# Every permission has its reason in docs/native-app.md › Permissions, and most of them a line in
# the Play Console. A new one belongs in all three places.
PERMISSIONS = {
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.CAMERA",
    "android.permission.RECORD_AUDIO",
    "android.permission.MODIFY_AUDIO_SETTINGS",
    "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.POST_PROMOTED_NOTIFICATIONS",
    "android.permission.SCHEDULE_EXACT_ALARM",
    "android.permission.RECEIVE_BOOT_COMPLETED",
    # androidx.core: receivers registered at run time stay closed to other apps
    "ch.kpfront.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
}
# Firebase brings these with a google-services.json.
PUSH_PERMISSIONS = {
    "android.permission.WAKE_LOCK",
    "com.google.android.c2dm.permission.RECEIVE",
}
# Doors other apps can use: the start screen and «Teilen».
EXPORTED = {"ch.kpfront.app.MainActivity", "ch.kpfront.app.ShareActivity"}

problems: list[str] = []


def expect(ok: object, problem: str) -> None:
    if not ok:
        problems.append(problem)


def tool(name: str, *args: str) -> str:
    sdk = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or Path.home() / "android-sdk")
    found = sorted(sdk.glob(f"build-tools/*/{name}"))
    if not found:
        sys.exit(f"{name} missing: install the Android build tools (ANDROID_HOME)")
    run = subprocess.run([str(found[-1]), *args], capture_output=True, text=True)
    if run.returncode:
        sys.exit(f"{name} {args[0]}: {run.stderr.strip() or run.stdout.strip()}")
    return run.stdout


def check_manifest(apk: Path) -> None:
    badging = tool("aapt2", "dump", "badging", str(apk))
    tree = tool("aapt2", "dump", "xmltree", "--file", "AndroidManifest.xml", str(apk))
    expect("application-debuggable" not in badging, "the app is debuggable")
    for flag in ("usesCleartextTraffic", "testOnly", "allowBackup"):
        expect(not re.search(rf":{flag}\([^)]*\)=true", tree), f"the manifest sets {flag}")

    asked = set(re.findall(r"uses-permission(?:-sdk-\d+)?: name='([^']+)'", badging))
    push = "com.google.android.c2dm.permission.RECEIVE" in asked
    allowed = PERMISSIONS | (PUSH_PERMISSIONS if push else set())
    expect(not asked - allowed, f"permissions nobody explained: {', '.join(sorted(asked - allowed))}")
    expect(not allowed - asked, f"permissions gone missing: {', '.join(sorted(allowed - asked))}")

    # one block per component; its own attributes come before its children
    for block in re.split(r"\n\s+E: (?=activity|service|receiver|provider)", tree)[1:]:
        own = re.split(r"\n\s+E: ", block)[0]
        name = re.search(r':name\([^)]*\)="([^"]+)"', own)
        if name and re.search(r":exported\([^)]*\)=true", own) and not re.search(r":permission\([^)]*\)=", own):
            expect(name[1] in EXPORTED or push, f"open to other apps: {name[1]}")

    network = tool("aapt2", "dump", "xmltree", "--file", "res/xml/network_security_config.xml", str(apk)) \
        if "res/xml/network_security_config.xml" in zipfile.ZipFile(apk).namelist() else ""
    expect('cleartextTrafficPermitted="true"' not in network, "the network rules allow HTTP")


def check_files(archive: Path, assets: str) -> None:
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        web = f"{assets}public/"
        expect(f"{web}index.html" in names, f"{archive.name}: no web code inside")
        expect(f"{web}sw.js" in names, f"{archive.name}: no service worker inside")
        expect(not [n for n in names if n.endswith((".map", ".gz", ".br"))], f"{archive.name}: source maps or compressed twins inside")
        native = [n for n in names if n.endswith(".so")]
        expect(not native, f"{archive.name}: native libraries need 16 KB pages, check them: {', '.join(native[:4])}")
        # named only as text (TruppWatch.kt): resource shrinking drops it, and the alarm is silent
        expect(any(n.endswith(".wav") for n in names), f"{archive.name}: the alarm sound is missing")

        config = json.loads(z.read(f"{assets}capacitor.config.json"))
        expect("server" not in config, f"{archive.name}: capacitor.config.json names a server")
        expect(config.get("loggingBehavior", config.get("android", {}).get("loggingBehavior")) == "none", f"{archive.name}: the web view logs")
        page = z.read(f"{web}index.html").decode() if f"{web}index.html" in names else ""
        # «self» would let the station's answers run as scripts (scripts/native-build.ts)
        expect("script-src https://station.invalid/assets/ " in page, f"{archive.name}: the page's policy is not the app's own")


def main() -> None:
    aab, apk = (Path(a) for a in sys.argv[1:3]) if len(sys.argv) == 3 else (
        OUTPUTS / "bundle/release/app-release.aab",
        OUTPUTS / "apk/release/app-release.apk",
    )
    for path in (aab, apk):
        if not path.exists():
            sys.exit(f"{path} missing – without the upload key Gradle writes app-release-unsigned.apk (docs/native-app.md › Release)")
    check_manifest(apk)
    check_files(apk, "assets/")
    check_files(aab, "base/assets/")
    signer = tool("apksigner", "verify", "--print-certs", str(apk))
    expect("CN=Android Debug" not in signer, "signed with the debug key")

    with zipfile.ZipFile(aab) as z:
        expect([n for n in z.namelist() if n.startswith("META-INF/") and n.endswith((".RSA", ".EC"))], "the bundle is not signed")

    for problem in problems:
        print(f"✗ {problem}")
    if problems:
        sys.exit(1)
    print(f"✓ {aab.name} {aab.stat().st_size / 1e6:.1f} MB · {apk.name} {apk.stat().st_size / 1e6:.1f} MB")


main()
