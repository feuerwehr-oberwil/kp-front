"""The rules both apps share for their live link (app/live_link)."""

import random
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app import live_link
from app.live_link import Address, Answer, Contact, Decision, Envelope, Mark, Person, Report, State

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


def test_people_are_compared_by_an_id_and_never_by_name():
    anna = Person(name="Muster Anna", ids=["divera:7"])
    assert live_link.same_person(anna, Person(name="A. Muster", ids=["divera:7", "x:1"]))
    assert not live_link.same_person(anna, Person(name="Muster Anna"))
    assert not live_link.same_person(anna, Person(name="Muster Anna", ids=["divera:8"]))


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
    assert live_link.same_value(Address(address=a), Address(address=b)) is same


def test_an_address_is_its_text_and_its_position():
    at = Address(address="Musterweg 28", lat=47.5, lng=7.5)
    near = at.model_copy(update={"lat": 47.5001})  # 11 m
    far = at.model_copy(update={"lng": 7.5003})  # 23 m
    assert live_link.same_value(at, near) and not live_link.same_value(at, far)
    assert live_link.same_value(at, Address(address="Musterweg 28")), "one without a position says nothing of it"


def test_a_looked_up_position_is_never_a_difference():
    here = Address(address="Hauptstrasse 5", lat=47.5, lng=7.5)
    far = here.model_copy(update={"lat": 47.51})
    assert not live_link.same_value(here, far)
    assert live_link.same_value(here, far.model_copy(update={"rough": True}))


@pytest.mark.parametrize("before", [{}, {"lat": 47.5, "lng": 7.5, "rough": True}], ids=["no pin", "looked up"])
def test_a_pin_is_measured_from_its_first_sure_position(before):
    text = Address(address="Hauptstrasse 5", **before)
    sure = Address(address="Hauptstrasse 5", lat=47.5, lng=7.5)
    moved = sure.model_copy(update={"lat": 47.501})
    first = live_link.look(None, text, None, version=1, have=0, now=NOW)
    placed = live_link.look(first, sure, text, version=2, have=1, now=NOW)
    assert placed.value.mark == first.value.mark, "a position that was found is no change"
    assert live_link.judge(placed, moved.model_copy(update={"mark": Mark(at=2, after=1)})) == "theirs"
    after = live_link.look(placed, moved, sure, version=3, have=1, now=NOW)
    assert after.value.mark.at == 3


def test_moving_a_looked_up_pin_is_a_change():
    guess = Address(address="Hauptstrasse 5", lat=47.5, lng=7.5, rough=True)
    first = live_link.look(None, guess, None, version=1, have=0, now=NOW)
    moved = live_link.look(
        first, Address(address="Hauptstrasse 5", lat=47.501, lng=7.5), None, version=2, have=1, now=NOW
    )
    assert (moved.value.mark.at, moved.value.lat) == (2, 47.501)


def test_a_contact_is_one_value_of_name_and_number():
    anna = Contact(name="Muster  Anna", phone="061 111 11 11")
    assert live_link.same_value(anna, Contact(name="muster anna", phone="0611111111"))
    assert not live_link.same_value(anna, Contact(name="Muster Anna"))
    assert live_link.same_value(Contact(name=" "), Contact())
    assert not live_link.same_value(Contact(), Contact(none=True)), "«Entfällt» is a value"


class Side:
    """One app with one shared value. It takes by itself what may be taken, and remembers what every
    author knew, so the tests can tell a lost value from a replaced one."""

    def __init__(self, name: str) -> None:
        self.name, self.value, self.track = name, Contact(), None
        self.out = self.have = 0
        self.theirs: Contact | None = None
        self.sent = ""
        self.knows: set[str] = {""}
        self.author_knew: dict[str, set[str]] = {}

    def look(self) -> None:
        self.track = live_link.look(self.track, self.value, self.theirs, version=self.out + 1, have=self.have, now=NOW)

    def type(self, name: str) -> None:
        self.value = Contact(name=name)
        self.knows.add(name)
        self.author_knew[name] = set(self.knows)

    def say(self) -> tuple[int, Contact]:
        self.look()
        assert self.track
        said = self.track.value
        if (now := said.model_dump_json()) != self.sent:
            self.out, self.sent = self.out + 1, now
        return self.out, said

    def hear(self, message: tuple[int, Contact]) -> None:
        version, theirs = message
        if version <= self.have:
            return
        self.look()
        self.have, self.theirs = version, theirs
        self.judge()

    def judge(self) -> str:
        self.look()
        assert self.track
        verdict = live_link.judge(self.track, self.theirs)
        if verdict == "theirs" and self.theirs:
            # Whoever wrote the new value knew the one it replaces.
            by = self.author_knew.get(self.theirs.name)
            assert by is None or self.value.name in by, f"{self.value.name} was lost"
            self.accept()
        else:
            self.track = live_link.settle(self.track, verdict, self.have)
            if self.theirs and verdict != "both":
                self.knows.add(self.theirs.name)
        return verdict

    def accept(self) -> None:
        assert self.theirs
        self.value = self.theirs.model_copy(update={"mark": Mark()})
        self.track = live_link.take(self.theirs, self.have, NOW)
        self.knows.add(self.theirs.name)

    def keep(self) -> None:
        assert self.track and self.theirs
        self.track = live_link.keep(self.track, version=self.out + 1, have=self.have)
        self.knows.add(self.theirs.name)


def _exchange(a: Side, b: Side, times: int = 3) -> tuple[str, str]:
    for _ in range(times):
        b.hear(a.say())
        a.hear(b.say())
    return a.judge(), b.judge()


def _agreed(name: str = "Anna") -> tuple[Side, Side]:
    a, b = Side("front"), Side("rueck")
    a.type(name)
    b.author_knew = a.author_knew
    _exchange(a, b)
    assert b.value.name == name
    return a, b


def test_a_change_in_one_app_counts_and_two_changes_are_a_question_in_both():
    a, b = _agreed()
    b.type("Beat")
    assert _exchange(a, b) == ("same", "same") and a.value.name == "Beat"
    a.type("Carla")
    b.type("Dora")
    assert _exchange(a, b) == ("both", "both")
    assert (a.value.name, b.value.name) == ("Carla", "Dora")


def test_cleared_on_one_side_is_cleared_and_against_a_change_it_is_a_question():
    a, b = _agreed()
    a.type("")
    assert _exchange(a, b) == ("same", "same") and b.value.name == ""
    a, b = _agreed()
    a.type("")
    b.type("Beat")
    assert _exchange(a, b) == ("both", "both")


def test_an_app_that_never_had_a_value_takes_it_and_clears_nothing():
    a, b = Side("front"), Side("rueck")
    b.type("Beat")
    assert _exchange(a, b) == ("same", "same") and a.value.name == b.value.name == "Beat"


def test_an_echo_of_an_earlier_value_changes_nothing():
    a, b = _agreed()
    a.type("Beat")
    b.hear(a.say())
    echo = b.say()  # «Beat», taken from a
    a.type("Carla")
    a.say()
    a.hear(echo)
    assert a.judge() == "mine" and _exchange(a, b) == ("same", "same") and b.value.name == "Carla"


def test_typed_back_to_the_agreed_value_leaves_only_the_others_change():
    a, b = _agreed()
    a.type("Beat")
    message = a.say()
    b.type("Carla")
    a.type("Anna")
    b.hear(message)
    assert _exchange(a, b) == ("same", "same") and a.value.name == "Carla"


def test_an_answer_counts_in_both_and_a_new_value_asks_again():
    a, b = _agreed()
    a.type("Carla")
    b.type("Dora")
    _exchange(a, b)
    a.keep()
    assert _exchange(a, b) == ("apart", "apart")
    b.type("Emil")
    assert _exchange(a, b) == ("both", "mine")
    a.accept()
    assert _exchange(a, b) == ("same", "same") and a.value.name == "Emil"


def test_typed_over_an_open_question_it_stays_one():
    a, b = _agreed()
    a.type("Carla")
    b.type("Dora")
    _exchange(a, b)
    a.type("Emil")
    assert _exchange(a, b) == ("both", "both") and b.value.name == "Dora"


def test_after_a_restored_backup_a_value_that_differs_is_a_question():
    a, b = _agreed()
    a.look()
    backup = (a.value, a.track, a.out, a.have, a.theirs)
    a.type("Beat")
    _exchange(a, b)
    a.value, a.track, _out, a.have, a.theirs = backup
    a.track = live_link.lose(a.track, a.out + 1)
    assert a.judge() == "same"  # the other app's state in the backup agrees, and proves nothing
    assert _exchange(a, b) == ("both", "both") and b.value.name == "Beat"


@pytest.mark.parametrize("seed", range(150))
def test_whatever_the_order_no_typed_value_is_lost_and_both_end_alike(seed: int):
    chance = random.Random(seed)
    a, b = Side("front"), Side("rueck")
    b.author_knew = a.author_knew
    on_the_way: list[tuple[Side, tuple[int, Contact]]] = []
    for step in range(40):
        me, other = chance.choice([(a, b), (b, a)])
        match chance.randrange(6):
            case 0:
                me.type(chance.choice(["", f"{me.name} {step}"]))
            case 1 | 2:
                on_the_way.append((other, me.say()))
            case 3 | 4 if on_the_way:
                to, message = on_the_way.pop(chance.randrange(len(on_the_way)))
                if chance.random() < 0.8:
                    to.hear(message)
            case 5 if me.theirs and me.judge() == "both":
                chance.choice([me.accept, me.keep])()
    assert _exchange(a, b, 4) in {
        ("same", "same"),
        ("both", "both"),
        ("apart", "apart"),
        ("both", "mine"),
        ("mine", "both"),
    }
    if a.judge() == "same":
        assert a.value.name == b.value.name
