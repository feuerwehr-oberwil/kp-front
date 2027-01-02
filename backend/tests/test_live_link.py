"""The rules both apps share for their live link (app/live_link)."""

import random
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


def _hear(app, ours, theirs, known=None, named=None):
    return live_link.heard(app, ours, theirs, known=known, named=named)


def test_a_release_holds_until_somebody_who_knows_it_connects_again():
    released = Decision().then(released=True)
    back = released.then(released=False)
    for app in (live_link.FRONT, live_link.RUECK):
        assert _hear(app, released, back) == (back, True)
        assert _hear(app, back, released) == (back, False), "the other app does not know it yet"
        # Released in the other app too, at the same time: nobody took that one back.
        there = Decision().then(released=True)
        decision, confirmed = _hear(app, back, there)
        assert decision.released and not confirmed
        assert decision.steps == back.steps | there.steps
        assert not decision.then(released=False).released


def test_only_kp_front_says_whether_its_einsatz_is_there():
    drill = Decision().then(withdrawn=True)
    # KP Rück decided twice since, and knows nothing of the exercise, or of its end only.
    for theirs in (Decision().then(released=True).then(released=False), drill.then(withdrawn=False)):
        decision, confirmed = _hear(live_link.FRONT, drill, theirs)
        assert decision.withdrawn and not confirmed
        assert _hear(live_link.RUECK, theirs, decision) == (decision, True)


def _life_of_a_connection(seed: int) -> None:
    """Taps and exercises in both apps, messages lost or late, a backup restored; then all is exchanged."""
    rnd = random.Random(seed)
    apps = (live_link.FRONT, live_link.RUECK)
    holds = dict.fromkeys(apps, Decision())
    backup, late, drill = dict(holds), [], False
    taps: list[tuple[frozenset[str], bool]] = []  # its steps, released or connected again

    def deliver(to, said: Decision) -> bool:
        decision, confirmed = _hear(to, holds[to], said)
        holds[to] = decision
        return confirmed

    for _ in range(rnd.randint(4, 24)):
        app, other = rnd.sample(apps, 2)
        ours, what = holds[app], rnd.random()
        if what < 0.35:
            holds[app] = ours.then(released=not ours.released)
            assert holds[app].released != ours.released
            taps.append((holds[app].steps - ours.steps, holds[app].released))
        elif what < 0.5:
            drill = not drill
            holds[live_link.FRONT] = holds[live_link.FRONT].then(withdrawn=drill)
        elif what < 0.75:
            deliver(other, ours)
            if rnd.random() < 0.7:
                deliver(app, holds[other])
        elif what < 0.85:
            late.append((other, ours))
        elif late and what < 0.93:
            deliver(*late.pop(rnd.randrange(len(late))))
        elif what < 0.96:
            backup[app] = ours
        else:
            holds[app] = backup[app]
            if app == live_link.FRONT and holds[app].withdrawn != drill:  # its own fact is as old as the backup
                drill = holds[app].withdrawn
    for to, said in late:
        deliver(to, said)
    for _ in range(3):
        for app, other in (apps, apps[::-1]):
            deliver(other, holds[app])
    front, rueck = (holds[app] for app in apps)
    assert front == rueck and _hear(live_link.RUECK, rueck, front).confirmed
    assert front.withdrawn == drill
    known = [tap for tap in taps if tap[0] <= front.steps]  # the others were lost with the restored database
    undone = {step.removeprefix("-") for steps, released in known if not released for step in steps}
    assert front.released == any(released and not steps <= undone for steps, released in known)


def test_in_any_order_both_apps_agree_and_no_decision_is_forgotten():
    for seed in range(3000):
        try:
            _life_of_a_connection(seed)
        except AssertionError as error:
            raise AssertionError(f"seed {seed}") from error


def test_a_message_about_another_einsatz_decides_nothing():
    ours, theirs, here, other = Decision(), Decision().then(released=True), uuid4(), uuid4()
    assert _hear(live_link.RUECK, ours, theirs, here, other) is None
    for known, named in ((here, here), (None, other), (here, None)):
        assert _hear(live_link.RUECK, ours, theirs, known, named) == (theirs, True)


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
