"""tests/parts.py: the parts CI runs on several runners are together the whole suite."""

import pytest
from parts import parse_part, take


@pytest.mark.parametrize("total", [1, 2, 3, 7])
@pytest.mark.parametrize("count", [0, 1, 6, 4228])
def test_every_test_is_in_exactly_one_part(count: int, total: int):
    suite = [f"tests/test_x.py::test_{n}" for n in range(count)]
    parts = [take(suite, (index, total)) for index in range(1, total + 1)]
    assert sorted(test for part in parts for test in part) == sorted(suite)
    assert max(map(len, parts)) - min(map(len, parts)) <= 1


def test_a_part_is_named_i_of_n():
    assert parse_part("2/3") == (2, 3)


@pytest.mark.parametrize("value", ["0/2", "3/2", "2", "1/2/3", "a/b", ""])
def test_a_part_that_does_not_exist_is_refused(value: str):
    """An empty part would be green without a test."""
    with pytest.raises(ValueError):
        parse_part(value)


def test_a_test_is_in_the_same_part_in_whatever_order_it_is_collected():
    suite = [f"tests/test_x.py::test_{n}" for n in range(9)]
    assert take(reversed(suite), (2, 2)) == take(suite, (2, 2))


def test_pytest_keeps_the_part_it_was_asked_for():
    from conftest import pytest_collection_modifyitems

    deselected = []

    class Hook:
        def pytest_deselected(self, items):
            deselected.extend(items)

    class Config:
        hook = Hook()

        def __init__(self, part):
            self.part = part

        def getoption(self, name):
            assert name == "--part"
            return self.part

    class Item:
        def __init__(self, nodeid):
            self.nodeid = nodeid

    def ids(items):
        return [item.nodeid for item in items]

    items = [Item(f"t{n}") for n in (3, 0, 2, 1)]
    pytest_collection_modifyitems(Config(None), items)
    assert ids(items) == ["t3", "t0", "t2", "t1"]
    pytest_collection_modifyitems(Config((2, 2)), items)
    assert ids(items) == ["t3", "t1"]
    assert ids(deselected) == ["t0", "t2"]
