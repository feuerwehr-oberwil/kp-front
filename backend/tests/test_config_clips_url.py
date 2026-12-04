"""`identity.clipsUrl` – the Lern-Clips site the help and the menu link to (src/lib/lernen.ts).

Three states, and «switched off» must not collapse into «unset»: unset means the app's built-in
default site, «off» means no clip links at all. A stored value that is not a URL is served unset
(the default) rather than refusing the whole document – the `accentColor` lock-out rule.
"""

import pytest
from pydantic import ValidationError

from app.schemas import IdentityConfig, load_stored_config


@pytest.mark.parametrize(
    "value,stored",
    [
        (None, None),  # unset → the app's default
        ("https://lernen.kp-front.ch", "https://lernen.kp-front.ch"),
        ("  https://clips.example.ch/fw/  ", "https://clips.example.ch/fw/"),  # trimmed, else as typed
        ("https://clips.example.ch/?next=/", "https://clips.example.ch/?next=/"),
        ("off", "off"),
        ("OFF", "off"),
        ("", "off"),  # a cleared value is a deliberate «no links», never the empty string
        ("   ", "off"),
    ],
)
def test_a_url_or_off_is_accepted(value, stored):
    assert IdentityConfig(clipsUrl=value).clipsUrl == stored


@pytest.mark.parametrize(
    "value",
    [
        "lernen.kp-front.ch",
        "javascript:alert(1)",
        "ftp://x.ch",
        "https://?foo",
        "https://",
        "https://x.ch:video",
        "https://x.ch:65536",
        42,
    ],
)
def test_anything_else_is_refused_in_german(value):
    with pytest.raises(ValidationError) as e:
        IdentityConfig(clipsUrl=value)
    assert "http(s)-Adresse" in str(e.value)


@pytest.mark.parametrize("bad", ["kaputt", False, 42])
def test_a_bad_stored_value_falls_back_to_the_default(bad):
    doc = load_stored_config({"identity": {"appName": "Feuerwehr Steintal", "clipsUrl": bad}})
    assert doc.identity.clipsUrl is None
    assert doc.identity.appName == "Feuerwehr Steintal"
