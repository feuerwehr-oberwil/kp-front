"""Capacitor copy hook. Keep the iOS service worker bound to the configured deployment."""
import json
import os
import plistlib
from pathlib import Path
from urllib.parse import urlsplit

if os.environ["CAPACITOR_PLATFORM_NAME"] == "ios":
    host = urlsplit(json.loads(os.environ["CAPACITOR_CONFIG"])["server"]["url"]).hostname
    path = Path("ios/App/App/Info.plist")
    plist = plistlib.loads(path.read_bytes())
    if plist.get("WKAppBoundDomains") != [host]:
        plist["WKAppBoundDomains"] = [host]
        path.write_bytes(plistlib.dumps(plist, sort_keys=False))
