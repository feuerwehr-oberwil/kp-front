"""An empty optional setting means its default (app/config.py · `_blank_is_default`).

Compose passes every listed variable through, unset ones as "", and so do Railway and
`docker run -e X=`. `MAX_UPLOAD_MB=` used to stop the start; a malformed value still must.
"""

import pydantic
import pytest

from app.config import Settings

BLANK_IS_DEFAULT = {
    "TRUSTED_FORWARDED_HOPS": ("trusted_forwarded_hops", 0),
    "SEED_DATABASE": ("seed_database", True),
    "DEV_CREATE_ALL": ("dev_create_all", True),
    "MAX_UPLOAD_MB": ("max_upload_mb", 110),
    "PLANS_PULL_INTERVAL_MINUTES": ("plans_pull_interval_minutes", 60),
    "DEMO_RESET_SECONDS": ("demo_reset_seconds", 0),
    "REQUIRE_PLAN_DIGEST": ("require_plan_digest", None),
    "TRACCAR_FAKE": ("traccar_fake", False),
    "WEATHER_LAYER_ENABLED": ("weather_layer_enabled", True),
    "VISIT_STATS": ("visit_stats", False),
    "EXPOSE_API_DOCS": ("expose_api_docs", False),
}


@pytest.mark.parametrize("blank", ["", "  "])
def test_an_empty_optional_setting_is_its_default(monkeypatch, blank):
    for env in BLANK_IS_DEFAULT:
        monkeypatch.setenv(env, blank)
    s = Settings(_env_file=None)
    assert {env: getattr(s, field) for env, (field, _) in BLANK_IS_DEFAULT.items()} == {
        env: default for env, (_, default) in BLANK_IS_DEFAULT.items()
    }


@pytest.mark.parametrize(("env", "value"), [("MAX_UPLOAD_MB", "abc"), ("DEV_CREATE_ALL", "vielleicht")])
def test_a_malformed_value_still_stops_the_start(monkeypatch, env, value):
    monkeypatch.setenv(env, value)
    with pytest.raises(pydantic.ValidationError, match=BLANK_IS_DEFAULT[env][0]):
        Settings(_env_file=None)


def test_a_blank_outside_the_list_still_stops_the_start(monkeypatch):
    """Not every blank turns into «absent»: an internal tuning value left empty is a mistake."""
    monkeypatch.setenv("PUSH_CHECK_SECONDS", "")
    with pytest.raises(pydantic.ValidationError, match="push_check_seconds"):
        Settings(_env_file=None)
