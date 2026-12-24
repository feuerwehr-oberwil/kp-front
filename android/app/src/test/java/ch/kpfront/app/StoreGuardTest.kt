package ch.kpfront.app

import androidx.sqlite.SQLiteConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The list as Chromium 111 to 159 writes it (storage/browser/quota/quota_database.cc). */
class StoreGuardTest {
    private val file = File.createTempFile("QuotaManager", null)
    private fun <T> open(use: (SQLiteConnection) -> T): T {
        val db = BundledSQLiteDriver().open(file.path)
        return try { use(db) } finally { db.close() }
    }

    private fun chromiumsList() = open { db ->
        db.execSQL("CREATE TABLE buckets(id INTEGER PRIMARY KEY AUTOINCREMENT, storage_key TEXT NOT NULL, host TEXT NOT NULL, name TEXT NOT NULL, " +
            "use_count INTEGER NOT NULL, last_accessed INTEGER NOT NULL, last_modified INTEGER NOT NULL, expiration INTEGER NOT NULL, " +
            "quota INTEGER NOT NULL, persistent INTEGER NOT NULL, durability INTEGER NOT NULL) STRICT")
        listOf("fu.example.ch", "localhost").forEach {
            db.execSQL("INSERT INTO buckets VALUES (NULL, 'https://$it/', '$it', '_default', 1, 1, 1, 0, 0, 0, 0)")
        }
    }

    private fun marked() = open { db ->
        db.prepare("SELECT host FROM buckets WHERE persistent = 1").use { generateSequence { if (it.step()) it.getText(0) else null }.toList() }
    }

    @Test fun `the station's bucket is marked, no other one`() {
        chromiumsList()
        assertTrue(StoreGuard.keep(file, "https://fu.example.ch"))
        assertEquals(listOf("fu.example.ch"), marked())
        assertFalse(StoreGuard.keep(file, "https://other.example.ch"))
    }

    @Test fun `a list it does not know stays as it is`() {
        val unknown = "not a database".toByteArray()
        file.writeBytes(unknown)
        assertFalse(StoreGuard.keep(file, "https://fu.example.ch"))
        assertArrayEquals(unknown, file.readBytes())
        assertFalse(StoreGuard.keep(File(file.path + "-none"), "https://fu.example.ch"))
    }
}
