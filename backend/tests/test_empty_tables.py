"""conftest · _Cleaner: the next test starts on empty tables whose serial counters start at 1."""

import asyncio

import asyncpg
import pytest
from conftest import _Cleaner
from sqlalchemy import func, select, text

from app.database import Base
from app.models import ObjectRef, ObjectSite


async def _rows(db) -> dict[str, int]:
    return {
        t.name: n
        for t in Base.metadata.sorted_tables
        if (n := (await db.execute(select(func.count()).select_from(t))).scalar_one())
    }


async def test_a_parent_its_child_and_a_used_counter_are_gone(db_session, database_url):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("an in-memory database is gone with its engine")

    async def ref_id(external: str) -> int:
        """A new object with one outside id – a child row with a serial id – and that id."""
        site = ObjectSite(name="Schulhaus")
        db_session.add(site)
        await db_session.flush()
        ref = ObjectRef(object_id=site.id, source="test", external_id=external)
        db_session.add(ref)
        await db_session.commit()
        return ref.id

    assert [await ref_id("a"), await ref_id("b")] == [1, 2]
    assert await _rows(db_session) == {"objects": 2, "object_refs": 2}
    await db_session.rollback()  # end the reading transaction

    cleaner = _Cleaner()
    try:
        # its loop cannot run inside this test's: a thread stands in for «between two tests»
        await asyncio.to_thread(cleaner.empty, database_url)
        assert await _rows(db_session) == {}
        assert await ref_id("c") == 1

        await db_session.execute(text("DROP TABLE print_jobs CASCADE"))
        await db_session.commit()
        with pytest.raises(asyncpg.UndefinedTableError, match="print_jobs"):  # the next test rebuilds
            await asyncio.to_thread(cleaner.empty, database_url)
        refs = (await db_session.execute(select(func.count()).select_from(ObjectRef))).scalar_one()
        assert refs == 1, "all of it or nothing"
    finally:
        await asyncio.to_thread(cleaner.close)
