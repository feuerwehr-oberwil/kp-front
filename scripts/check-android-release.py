#!/usr/bin/env python3
"""Checks the signed Android release before anybody uploads it (`just native-release` ends here).

    python3 scripts/check-android-release.py [app-release.aab app-release.apk]

It reads the built files, not the sources: what a library adds to the merged manifest or what slips
into the assets shows only there. Needs the Android build tools (ANDROID_HOME)."""

import json
import os
import re
import struct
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
    # the alarm of a member of the crew; the operator is never asked for them
    "android.permission.USE_FULL_SCREEN_INTENT",
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_SYSTEM_EXEMPTED",
    "android.permission.WAKE_LOCK",
    "android.permission.VIBRATE",
    "android.permission.ACCESS_NOTIFICATION_POLICY",
    "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
    "android.permission.ACCESS_BACKGROUND_LOCATION",
    # androidx.core: receivers registered at run time stay closed to other apps
    "ch.kpfront.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
}
# Firebase brings this with a google-services.json.
PUSH_PERMISSIONS = {
    "com.google.android.c2dm.permission.RECEIVE",
}
# Doors other apps can use: the start screen and «Teilen».
EXPORTED = {"ch.kpfront.app.MainActivity", "ch.kpfront.app.ShareActivity"}

# The app's own SQLite: Android 13's cannot read the web view's list of stores (StoreGuard.kt).
# With a google-services.json, Firebase stores its settings with androidx.datastore.
NATIVE = {"libsqliteJni.so", "libdatastore_shared_counter.so"}

# The alarm of the Überwachung and the five of the crew (src/assets/crew-sounds).
SOUNDS = 6

# Above this, Google Play wants the code optimised with R8 from 15.02.2027 on (answer/18852573). With R8 it is about 2 MB:
# much more means that R8 did not run.
DEX_LIMIT = 5_000_000
# In the bundle: Google Play turns the names of a crash report back with it (docs/native-release.md › R8).
MAPPING = "BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map"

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


def check_manifest(apk: Path) -> str:
    """Its problems, and the version it names."""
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
    found = set()
    for block in re.split(r"\n\s+E: (?=activity|service|receiver|provider)", tree)[1:]:
        own = re.split(r"\n\s+E: ", block)[0]
        name = re.search(r':name\([^)]*\)="([^"]+)"', own)
        if name and re.search(r":exported\([^)]*\)=true", own) and not re.search(r":permission\([^)]*\)=", own):
            found.add(name[1])
    expect(found <= EXPORTED, f"open to other apps: {', '.join(sorted(found - EXPORTED))}")
    # both are always open: not seen here = aapt2 prints it differently, and the check above sees nothing
    expect(found >= EXPORTED, f"the check does not see the open doors: {', '.join(sorted(EXPORTED - found))}")

    # resource shrinking renames the file (res/8G.xml): the manifest's id leads to it
    rules = re.search(r":networkSecurityConfig\([^)]*\)=@(0x[0-9a-f]+)", tree)
    file = rules and re.search(rf"resource {rules[1]} .*\n\s+\(\) \(file\) (\S+)", tool("aapt2", "dump", "resources", str(apk)))
    network = tool("aapt2", "dump", "xmltree", "--file", file[1], str(apk)) if file else ""
    # `true` or `"true"`, by the version of the build tools
    http = re.findall(r'cleartextTrafficPermitted(?:\([^)]*\))?="?(\w+)', network)
    expect(http, "the check does not see the network rules")
    expect(set(http) <= {"false"}, "the network rules allow HTTP")

    # not unpacked at the install, a library is loaded out of the APK: it must lie there at 16 KB too
    try:
        tool("zipalign", "-c", "-P", "16", "4", str(apk))
    except SystemExit:
        expect(False, f"{apk.name}: the libraries do not lie at 16 KB (zipalign -c -P 16 4)")
    name, code = (re.search(rf"{key}='([^']*)'", badging)[1] for key in ("versionName", "versionCode"))
    return f"{name} (versionCode {code})"


def page_size(elf: bytes) -> int:
    """The smallest alignment of its loaded parts: Android phones with 16 KB pages need 16384."""
    wide = elf[4] == 2
    table = struct.unpack_from("<Q" if wide else "<I", elf, 32 if wide else 28)[0]
    size, count = struct.unpack_from("<HH", elf, 54 if wide else 42)
    parts = [table + i * size for i in range(count)]
    return min(struct.unpack_from("<Q" if wide else "<I", elf, at + (48 if wide else 28))[0]
               for at in parts if struct.unpack_from("<I", elf, at)[0] == 1)


def check_files(archive: Path, assets: str) -> None:
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        dex = sum(i.file_size for i in z.infolist() if i.filename.endswith(".dex"))
        expect(dex < DEX_LIMIT, f"{archive.name}: {dex / 1e6:.1f} MB of DEX code: R8 did not run")
        web = f"{assets}public/"
        expect(f"{web}index.html" in names, f"{archive.name}: no web code inside")
        expect(f"{web}sw.js" in names, f"{archive.name}: no service worker inside")
        expect(not [n for n in names if n.endswith((".map", ".gz", ".br")) and n != MAPPING], f"{archive.name}: source maps or compressed twins inside")
        for name in (n for n in names if n.endswith(".so")):
            expect(name.rsplit("/", 1)[1] in NATIVE, f"{archive.name}: a native library nobody explained: {name}")
            expect(page_size(z.read(name)) >= 16384, f"{archive.name}: {name} is not built for 16 KB pages")
        # named only as text (TruppWatch.kt): resource shrinking drops one, and the alarm is silent
        sounds = len([n for n in names if n.endswith(".wav")])
        expect(sounds == SOUNDS, f"{archive.name}: {sounds} alarm sounds instead of {SOUNDS}")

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
            sys.exit(f"{path} missing – without the upload key Gradle writes app-release-unsigned.apk (docs/native-release.md)")
    version = check_manifest(apk)
    check_files(apk, "assets/")
    check_files(aab, "base/assets/")
    signer = tool("apksigner", "verify", "--print-certs", str(apk))
    expect("CN=Android Debug" not in signer, "signed with the debug key")

    with zipfile.ZipFile(aab) as z:
        expect([n for n in z.namelist() if n.startswith("META-INF/") and n.endswith((".RSA", ".EC"))], "the bundle is not signed")
        expect(MAPPING in z.namelist(), "no mapping file inside: nobody could read a crash report")

    for problem in problems:
        print(f"✗ {problem}")
    if problems:
        sys.exit(1)
    print(f"✓ {version} · {aab.name} {aab.stat().st_size / 1e6:.1f} MB · {apk.name} {apk.stat().st_size / 1e6:.1f} MB")


main()
