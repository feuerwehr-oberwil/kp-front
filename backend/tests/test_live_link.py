"""The rules both apps share for their live link (app/live_link)."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app import live_link
from app.live_link import Answer, Decision, Envelope, Person, Report, State

NOW = datetime(2030, 1, 1, 12, tzinfo=UTC)


def _envelope(version: int, digest: str = "a") -> Envelope:
    return Envelope(sender="kp-front", incident=uuid4(), version=version, digest=digest, state=State())


def test_a_state_is_new_a_sign_of_life_or_old():
    assert live_link.news(_envelope(3), 2, "x") == "new"
    assert live_link.news(_envelope(2), 2, "a") == "same"
    assert live_link.news(_envelope(1), 2, "a") == "old"


def test_the_same_version_with_another_content_is_not_taken_and_not_confirmed():
    restored = _envelope(5, "mine")
    assert live_link.news(restored, 5, "theirs") == "old"
    assert not live_link.held(restored, Answer(status="linked", have=5, digest="theirs"))
    assert not live_link.held(restored, Answer(status="linked", have=4, digest="mine"))
    assert live_link.held(restored, Answer(status="linked", have=5, digest="mine"))


def test_a_sender_restored_from_a_backup_counts_on_above_the_receiver():
    assert live_link.next_version(own=4, have=90) == 91
    assert live_link.next_version(own=4, have=4) == 5


def test_the_later_decision_about_the_connection_wins_and_a_tie_keeps_them_apart():
    released, back = Decision(1, released=True), Decision(2)
    assert live_link.later(released, back) == live_link.later(back, released) == back
    deleted = Decision(1, withdrawn=True)
    assert live_link.later(released, deleted) == live_link.later(deleted, released) == Decision(1, True, True)


def test_a_message_about_another_einsatz_decides_nothing():
    ours, theirs, here, other = Decision(1), Decision(5, released=True), uuid4(), uuid4()
    assert live_link.heard(ours, theirs, known=here, named=other) is None
    for known, named in ((here, here), (None, other), (here, None)):
        assert live_link.heard(ours, theirs, known=known, named=named) == theirs


def test_the_links_secret_is_its_own():
    key, alarm = "k" * 32, "a" * 32
    assert live_link.key_problem(key, alarm) is None
    assert live_link.key_problem("", alarm) is None and live_link.key_problem("false", alarm) is None
    assert live_link.key_problem(alarm, alarm) and live_link.key_problem("true", alarm)


def test_an_error_about_an_envelope_shows_no_text_of_it():
    with pytest.raises(ValidationError) as error:
        State.model_validate({"report": {"summary": ["Keller, Muster Anna"]}})
    assert "Muster" not in str(error.value)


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
