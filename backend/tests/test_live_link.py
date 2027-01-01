"""The rules both apps share for their live link (app/live_link)."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app import live_link
from app.live_link import Envelope, Person, Report, State

NOW = datetime(2030, 1, 1, 12, tzinfo=UTC)


def test_only_a_newer_version_is_news():
    assert live_link.news(3, 2)
    assert not live_link.news(2, 2)
    assert not live_link.news(1, 2)


def test_a_sender_restored_from_a_backup_counts_on_above_the_receiver():
    assert live_link.next_version(own=4, have=90) == 91
    assert live_link.next_version(own=4, have=4) == 5


def test_the_later_decision_about_the_connection_wins_and_a_tie_keeps_them_apart():
    assert live_link.newer_turn(2, False, 1, True)
    assert not live_link.newer_turn(1, False, 2, True)
    assert live_link.newer_turn(1, True, 1, False)
    assert not live_link.newer_turn(1, False, 1, True)


def test_silence_counts_later_for_a_closed_einsatz():
    last = NOW - timedelta(minutes=5)
    assert live_link.silent(last, NOW, closed=False)
    assert not live_link.silent(last, NOW, closed=True)
    assert live_link.silent(None, NOW, closed=True)


def test_a_field_of_a_newer_app_is_ignored_and_a_missing_part_says_nothing():
    got = Envelope.model_validate(
        {"sender": "kp-front", "incident": str(uuid4()), "state": {"later": 1}, "another": True, "version": 1}
    )
    assert got.state == State()
    assert got.state.report is None


def test_the_digest_follows_the_content():
    one, two = State(report=Report(summary="a")), State(report=Report(summary="b"))
    assert live_link.digest(one) != live_link.digest(two)
    assert live_link.digest(one) == live_link.digest(one.model_copy(deep=True))


@pytest.mark.parametrize(
    "url", ["https://x.example/api/alarms", "https://x.example/api/alarms/", "https://x.example/api/alarms?a=b"]
)
def test_the_link_sits_beside_the_intake(url: str):
    assert live_link.link_url(url) == "https://x.example/api/alarms/link"


def test_the_backoff_grows_and_stays_at_its_last_step():
    assert live_link.wait(1) < live_link.wait(3)
    assert live_link.wait(50) == live_link.BACKOFF[-1]


def test_people_are_compared_by_id_first_and_by_name_without_one():
    anna = Person(name="Muster Anna", ids=["divera:7"])
    assert live_link.same_person(anna, Person(name="A. Muster", ids=["divera:7"]))
    assert live_link.same_person(anna, Person(name="Anna  MUSTER"))
    assert not live_link.same_person(anna, Person(name="Muster Anna", ids=["divera:8"]))
