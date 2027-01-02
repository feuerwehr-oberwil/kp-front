"""The rules both apps share for their live link (app/live_link)."""

import random
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app import live_link
from app.live_link import Address, Answer, Contact, Decision, Envelope, Person, Report, State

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


def test_people_are_compared_by_an_id_and_never_by_name():
    anna = Person(name="Muster Anna", ids=["divera:7"])
    assert live_link.same_person(anna, Person(name="A. Muster", ids=["divera:7", "x:1"]))
    assert not live_link.same_person(anna, Person(name="Muster Anna"))
    assert not live_link.same_person(anna, Person(name="Muster Anna", ids=["divera:8"]))


@pytest.mark.parametrize(
    ("a", "b", "same"),
    [
        ("Musterweg 28", "musterweg 28,  9999 Musterdorf", True),
        ("Musterweg 28", "Musterweg 28, 9999 St. Muster BL", True),
        ("Musterweg 28, Musterdorf", "Musterweg 28 9999 Musterdorf (BL)", True),
        ("Musterweg 28, 9999 Musterdorf", "Musterweg 28, 9999 Musterdorf BL", True),
        ("Musterweg 28, 9999 Musterdorf", "Musterweg 28, 9999 Beispielen", False),
        ("Musterweg 28, 9999 Musterdorf", "Musterweg 28, 9998 Musterdorf", False),
        ("Musterweg 28", "Musterweg 28 Eingang West", False),
        ("Musterweg 28", "Musterweg 28, Hinterhof", False),
        ("Musterweg 28, 9999 Musterdorf", "Musterweg 28, 9999 Musterdorf EG", False),
        ("Musterweg 28, 9999 Musterdorf EG", "Musterweg 28, 9999 Musterdorf UG", False),
        ("Musterweg 28", "Musterweg 28, 9999 Musterdorf OG", False),
        ("Musterweg 28", "Musterweg 28, 9999 Musterdorf, Eingang West", False),
        ("Musterweg 28, 9999 Musterdorf", "Musterweg 28, Eingang West, 9999 Musterdorf", False),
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


def _look(value: Address, track=None, theirs=None):
    return live_link.follow(track, value, theirs, NOW)


@pytest.mark.parametrize("before", [{}, {"lat": 47.5, "lng": 7.5, "rough": True}], ids=["no pin", "looked up"])
def test_the_first_sure_position_is_no_edit_and_a_moved_pin_is_one(before):
    sure = Address(address="Hauptstrasse 5", lat=47.5, lng=7.5)
    first, _ = _look(Address(address="Hauptstrasse 5", **before))
    placed, _ = _look(sure, first)
    assert placed.value.mark == first.value.mark
    moved, _ = _look(sure.model_copy(update={"lat": 47.501}), placed)
    assert len(moved.value.mark.edits) == 2


def test_moving_a_looked_up_pin_is_an_edit():
    first, _ = _look(Address(address="Hauptstrasse 5", lat=47.5, lng=7.5, rough=True))
    moved, _ = _look(Address(address="Hauptstrasse 5", lat=47.501, lng=7.5), first)
    assert len(moved.value.mark.edits) == 2


def test_a_pin_moved_in_small_steps_is_an_edit_once_it_left_the_other_apps():
    at = Address(address="Hauptstrasse 5", lat=47.5, lng=7.5)
    agreed, verdict = track, _ = _look(at, theirs=at)
    for step in (1, 2):  # 11 m each
        track, verdict = _look(at.model_copy(update={"lat": 47.5 + step * 0.0001}), track, at)
    assert verdict == "mine" and len(track.value.mark.edits) == len(agreed.value.mark.edits) + 1


def test_an_address_that_was_removed_is_offered_again_by_the_other_app():
    there = Address(address="Musterweg 4", mark=live_link.Mark(edits=["there"]))
    here, _verdict = _look(Address(address="Musterweg 4"), theirs=there)
    here, verdict = _look(Address(address=""), here, there)
    assert (verdict, here.value.mark.edits) == ("theirs", [])
    assert _look(Address(address=""), live_link.keep(here, there), there)[1] == "apart"


def test_a_contact_is_one_value_of_name_and_number():
    anna = Contact(name="Muster  Anna", phone="061 111 11 11")
    assert live_link.same_value(anna, Contact(name="muster anna", phone="0611111111"))
    assert not live_link.same_value(anna, Contact(name="Muster Anna"))
    assert live_link.same_value(Contact(name=" "), Contact())
    assert not live_link.same_value(Contact(), Contact(none=True)), "«Entfällt» is a value"


#: A version, its value, and every value that was known when somebody wrote this one (`Side.story`).
Message = tuple[int, Contact, frozenset[str]]


class Side:
    """One app with one shared value, and the link around it as far as the rule needs it. KP Rück takes by
    itself what may be taken; in KP Front everything waits for a tap. `story` goes along beside the rule,
    so the tests can tell a lost value from a replaced one."""

    def __init__(self, app: live_link.App) -> None:
        self.app = app
        self.value, self.track = Contact(), None
        self.story = self.their_story = frozenset({""})
        self.out = self.have = 0
        self.theirs: Contact | None = None
        self.sent = self.got = ""

    def verdict(self) -> str:
        self.track, verdict = live_link.follow(self.track, self.value, self.theirs, NOW)
        if verdict == "same":
            self.story |= self.their_story
        return verdict

    def type(self, name: str) -> None:
        self.value = Contact(name=name)
        self.story |= {name}
        self.verdict()

    def say(self) -> Message:
        self.verdict()
        assert self.track and isinstance(self.track.value, Contact)
        if (now := self.track.value.model_dump_json()) != self.sent:
            self.out, self.sent = self.out + 1, now
        return self.out, self.track.value, self.story

    def hear(self, message: Message) -> tuple[int, str]:
        """The answer: what this app holds."""
        version, theirs, story = message
        if version > self.have:
            self.verdict()
            self.have, self.theirs, self.their_story = version, theirs, story
            self.got = theirs.model_dump_json()
            self.settle()
        return self.have, self.got

    def confirm(self, answer: tuple[int, str]) -> None:
        """The answer to the newest message, as `held` reads it."""
        if answer != (self.out, self.sent):
            self.out, self.sent = max(self.out, answer[0]), ""

    def settle(self) -> str:
        verdict = self.verdict()
        if verdict == "theirs" and self.app == "kp-rueck":
            assert self.value.name in self.their_story, f"{self.value.name!r} was lost"
            self.accept()
            return self.verdict()
        return verdict

    def accept(self) -> None:
        assert self.track and self.theirs
        self.track = live_link.take(self.track, self.theirs, NOW)
        self.value = self.theirs
        self.story |= self.their_story

    def keep(self) -> None:
        assert self.track and self.theirs
        self.track = live_link.keep(self.track, self.theirs)

    def backup(self) -> dict:
        self.verdict()
        return dict(self.__dict__)

    def restore(self, backup: dict) -> None:
        self.__dict__.update(backup)


def _send(a: Side, b: Side) -> None:
    a.confirm(b.hear(a.say()))


def _exchange(a: Side, b: Side, times: int = 4) -> tuple[str, str]:
    for _ in range(times):
        _send(a, b)
        _send(b, a)
    return a.settle(), b.settle()


def _sides() -> tuple[Side, Side]:
    return Side("kp-front"), Side("kp-rueck")


def _agreed(name: str = "Anna") -> tuple[Side, Side]:
    front, rueck = _sides()
    front.type(name)
    assert _exchange(front, rueck) == ("same", "same") and rueck.value.name == name
    return front, rueck


def _asked() -> tuple[Side, Side]:
    front, rueck = _agreed()
    front.type("Carla")
    rueck.type("Dora")
    assert _exchange(front, rueck) == ("both", "both")
    return front, rueck


def test_a_change_in_one_app_counts_and_two_changes_are_a_question_in_both():
    front, rueck = _agreed()
    front.type("Beat")
    assert _exchange(front, rueck) == ("same", "same") and rueck.value.name == "Beat"
    rueck.type("Carla")
    assert _exchange(front, rueck) == ("theirs", "mine") and front.value.name == "Beat"
    front.accept()
    assert _exchange(front, rueck) == ("same", "same")
    front, rueck = _asked()
    assert (front.value.name, rueck.value.name) == ("Carla", "Dora")


def test_cleared_on_one_side_is_cleared_and_against_a_change_it_is_a_question():
    front, rueck = _agreed()
    front.type("")
    assert _exchange(front, rueck) == ("same", "same") and rueck.value.name == ""
    front, rueck = _agreed()
    front.type("")
    rueck.type("Beat")
    assert _exchange(front, rueck) == ("both", "both")


def test_an_app_that_never_had_a_value_takes_it_and_clears_nothing():
    front, rueck = _sides()
    front.type("Beat")
    assert _exchange(front, rueck) == ("same", "same") and rueck.value.name == "Beat"


def test_an_echo_of_an_earlier_value_changes_nothing():
    front, rueck = _agreed()
    front.type("Beat")
    _send(front, rueck)
    echo = rueck.say()  # «Beat», taken from KP Front
    front.type("Carla")
    front.say()
    front.hear(echo)
    assert front.verdict() == "mine"
    assert _exchange(front, rueck) == ("same", "same") and rueck.value.name == "Carla"


@pytest.mark.parametrize("keeps", [0, 1], ids=["front", "rueck"])
def test_what_one_keeps_both_show_until_somebody_edits_or_takes_over(keeps: int):
    sides = _asked()
    one, other = sides[keeps], sides[1 - keeps]
    one.keep()
    assert _exchange(*sides) == ("apart", "apart")
    assert (sides[0].value.name, sides[1].value.name) == ("Carla", "Dora")
    for editor in (one, other):
        editor.type(f"Emil, {editor.app}")
        assert _exchange(*sides) == ("both", "both")
        one.keep()
        assert _exchange(*sides) == ("apart", "apart")
    other.accept()
    assert _exchange(*sides) == ("same", "same") and one.value.name == other.value.name


def test_answers_at_the_same_moment_never_end_in_a_silent_difference():
    front, rueck = _asked()
    front.keep()
    rueck.keep()
    assert _exchange(front, rueck) == ("apart", "apart")
    front, rueck = _asked()
    front.accept()
    rueck.accept()
    assert _exchange(front, rueck) == ("both", "both")
    assert (front.value.name, rueck.value.name) == ("Dora", "Carla")
    front.accept()
    assert _exchange(front, rueck) == ("same", "same")
    front, rueck = _asked()
    front.keep()
    rueck.accept()
    assert _exchange(front, rueck) == ("same", "same") and rueck.value.name == "Carla"


def test_typed_over_an_open_question_it_stays_one():
    front, rueck = _asked()
    front.type("Emil")
    assert _exchange(front, rueck) == ("both", "both") and rueck.value.name == "Dora"


@pytest.mark.parametrize("typed", ["Beat", ""], ids=["changed", "cleared"])
def test_after_a_restored_backup_the_later_value_counts_and_an_old_one_never_comes_back(typed: str):
    front, rueck = _agreed()
    backups = front.backup(), rueck.backup()
    front.type(typed)
    assert _exchange(front, rueck) == ("same", "same")
    rueck.restore(backups[1])
    assert _exchange(front, rueck) == ("same", "same") and rueck.value.name == typed
    front.restore(backups[0])
    assert _exchange(front, rueck) == ("theirs", "mine")
    assert (front.value.name, rueck.value.name) == ("Anna", typed)


@pytest.mark.parametrize("answer", ["accept", "keep"])
def test_typed_after_a_restored_backup_it_is_one_question_also_when_the_first_message_is_lost(answer: str):
    front, rueck = _agreed()
    backup = front.backup()
    front.type("Beat")
    _exchange(front, rueck)
    front.restore(backup)
    for name in ("Carla", "Dora", "Emil"):
        front.type(name)
        front.say()  # lost on the way
    assert _exchange(front, rueck) == ("both", "both") and rueck.value.name == "Beat"
    getattr(front, answer)()
    assert _exchange(front, rueck) == (("same", "same") if answer == "accept" else ("apart", "apart"))


def _walk(seed: int) -> None:
    """Edits, answers, lost and late messages and restored backups in any order, then everything arrives."""
    chance = random.Random(seed)
    sides = _sides()
    backups: dict[int, dict] = {}
    on_the_way: list[tuple[int, int, Message]] = []
    lives = [0, 0]
    for step in range(40):
        at = chance.randrange(2)
        me = sides[at]
        match chance.randrange(8):
            case 0:
                name = f"{me.app} {step}"
                # Clearing an empty one is no edit. Each cleared one has a name of its own here.
                me.type(chance.choice([" " * step, name]) if me.value.name.strip() else name)
            case 1 | 2:
                on_the_way.append((at, lives[at], me.say()))
            case 3 | 4 if on_the_way:
                sender, life, message = on_the_way.pop(chance.randrange(len(on_the_way)))
                if chance.random() < 0.8:
                    answer = sides[1 - sender].hear(message)
                    if life == lives[sender] and message[0] == sides[sender].out and chance.random() < 0.8:
                        sides[sender].confirm(answer)
            case 5 | 6 if me.theirs and me.verdict() in ("theirs", "both", "apart"):
                chance.choice([me.accept, me.keep])()
            case 7:
                if at in backups and chance.random() < 0.3:
                    me.restore(backups.pop(at))
                    lives[at] += 1
                else:
                    backups[at] = me.backup()
    front, rueck = sides

    def checked() -> tuple[str, str]:
        ends = _exchange(front, rueck)
        assert ends in {("same", "same"), ("both", "both"), ("apart", "apart"), ("theirs", "mine")}, ends
        assert (ends == ("same", "same")) == (front.value.name.strip() == rueck.value.name.strip())
        return ends

    ends = checked()
    if ends == ("same", "same"):
        return
    one = chance.choice(sides) if ends == ("both", "both") else front
    action = chance.choice([one.accept, one.keep])
    action()
    assert checked() == (("same", "same") if action == one.accept else ("apart", "apart"))


@pytest.mark.parametrize("block", range(10))
def test_whatever_the_order_no_typed_value_is_lost_and_one_answer_ends_it(block: int):
    for seed in range(block * 500, (block + 1) * 500):
        try:
            _walk(seed)
        except AssertionError as error:
            raise AssertionError(f"seed {seed}: {error}") from error
