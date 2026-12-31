"""Native alarm transport. Only the sender reads the service-account file."""

from dataclasses import dataclass
from functools import lru_cache
from threading import Lock
from typing import Literal
from urllib.parse import quote

import requests
from google.auth.exceptions import GoogleAuthError
from google.auth.transport.requests import Request
from google.oauth2.service_account import Credentials

from .config import settings

Outcome = Literal["accepted", "retry", "gone"]
_lock = Lock()


@dataclass(frozen=True)
class Message:
    title: str
    body: str | None
    tag: str
    target: str | None
    ttl: int
    urgent: bool
    incident_id: str | None = None

    def payload(self, token: str) -> dict:
        notification = {"title": self.title}
        if self.body is not None:
            notification["body"] = self.body
        target = self.target or ""
        url = (
            "/besuche/" + quote(target[7:], safe="")
            if target.startswith("besuch:")
            else ("/?kpn=" + quote(target, safe="") if target else "/")
        )
        if self.incident_id and target:
            url += "&einsatz=" + quote(self.incident_id, safe="")
        return {
            "message": {
                "token": token,
                "notification": notification,
                "data": {"url": url},
                "android": {
                    "priority": "HIGH",
                    "ttl": f"{self.ttl}s",
                    "notification": {
                        "channel_id": "alarm" if self.urgent else "hinweise",
                        "tag": self.tag,
                        "sound": "kp_alarm" if self.urgent else "default",
                        "notification_priority": "PRIORITY_MAX" if self.urgent else "PRIORITY_DEFAULT",
                        "default_vibrate_timings": True,
                        "visibility": "PUBLIC",
                    },
                },
            }
        }


@lru_cache(maxsize=1)
def _credentials(path: str) -> Credentials:
    return Credentials.from_service_account_file(path, scopes=["https://www.googleapis.com/auth/firebase.messaging"])


def send(token: str, message: Message) -> Outcome:
    """One HTTP v1 send. Retain the registration on credential, payload and transport failures."""
    try:
        with _lock:
            creds = _credentials(settings.fcm_service_account_file)
            if not creds.valid:
                creds.refresh(Request())
            bearer = creds.token
        response = requests.post(
            f"https://fcm.googleapis.com/v1/projects/{creds.project_id}/messages:send",
            headers={"Authorization": f"Bearer {bearer}"},
            json=message.payload(token),
            timeout=10,
            allow_redirects=False,
        )
        if response.status_code == 200:
            return "accepted"
        if response.status_code in (400, 404):
            error = response.json().get("error", {})
            reason = str(error.get("message", "")).lower()
            for detail in error.get("details", []):
                if detail.get("@type") == "type.googleapis.com/google.firebase.fcm.v1.FcmError":
                    code = detail.get("errorCode")
                    if code == "UNREGISTERED" or (code == "INVALID_ARGUMENT" and "registration token" in reason):
                        return "gone"
                if error.get("status") == "INVALID_ARGUMENT" and any(
                    item.get("field") == "message.token" for item in detail.get("fieldViolations", [])
                ):
                    return "gone"
    except (GoogleAuthError, OSError, ValueError, KeyError):
        # Credential and HTTP exceptions can carry sensitive material. Never log their text.
        return "retry"
    return "retry"
