"""The rules both apps share for their live link (app/live_link)."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app import live_link
from app.live_link import Contact, Envelope, Person, Report, State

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


def _judge(mine: str, theirs: str, refused: str | None = None, **track) -> str:
    return live_link.judge("contact", live_link.Track(**track), mine, theirs, refused)


def test_a_change_in_one_app_counts_and_two_changes_are_a_question():
    assert _judge("a", "a") == "same"
    assert _judge("a", "b", base="a") == "theirs"
    assert _judge("b", "a", base="a") == "mine"
    assert _judge("b", "c", base="a") == "both"


def test_without_a_common_value_the_empty_side_follows_and_empty_never_wins():
    assert _judge("", "b") == "theirs"
    assert _judge("a", "") == "mine"
    assert _judge("a", "b") == "both"
    assert _judge("a", "", base="a") == "mine"


def test_an_own_earlier_value_that_comes_back_is_an_echo():
    track = live_link.Track(base="a")
    for mine in ("b", "c"):
        track = live_link.follow("contact", track, mine, "a")
    assert live_link.judge("contact", track, "c", "b", None) == "mine"
    assert live_link.judge("contact", track, "c", "d", None) == "both"


def test_a_kept_value_is_not_asked_again_until_the_other_app_has_a_new_one():
    track = live_link.refuse(live_link.Track(base="a"), "c")
    assert live_link.judge("contact", track, "b", "c", None) == "mine"
    assert live_link.judge("contact", track, "b", "d", None) != "mine"
    # and the other app, which has "c", hears that it was decided
    assert _judge("c", "b", "c", base="a") == "refused"


def test_a_common_value_starts_afresh():
    track = live_link.follow("contact", live_link.Track(base="a", said=["b"], refused="x"), "c", "c")
    assert (track.base, track.said, track.refused) == ("c", [], None)


@pytest.mark.parametrize(
    ("a", "b", "same"),
    [
        ("Musterweg 28", "musterweg 28,  9999 Musterdorf", True),
        ("Musterweg 28", "Musterweg 28 a", False),
        ("Musterweg 28", "Musterweg 29, 9999 Musterdorf", False),
        ("Musterweg", "Musterweg 28", False),
        ("Musterweg 28, Musterdorf", "Musterweg 28, Beispielen", False),
        ("", "Musterweg 28", False),
    ],
)
def test_an_address_may_say_more_of_the_same_place(a: str, b: str, same: bool):
    keys = [live_link.value_key(live_link.Address(address=text)) for text in (a, b)]
    assert live_link.same_value("address", *keys) is same


def test_a_contact_is_one_value_of_name_and_number():
    key = live_link.value_key
    assert key(Contact(name="Muster  Anna", phone="061 111 11 11")) == key(
        Contact(name="muster anna", phone="0611111111")
    )
    assert key(Contact(name="Muster Anna")) != key(Contact(name="Muster Anna", phone="1"))
    assert key(Contact(name=" ", phone="")) == key(None) == ""
