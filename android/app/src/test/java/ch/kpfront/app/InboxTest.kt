package ch.kpfront.app

import android.net.Uri
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class InboxTest {
    private val context = RuntimeEnvironment.getApplication()
    private fun files() = File(context.filesDir, "inbox").walk().filter { it.isFile }.toList()

    @Test fun `another app's files are copied under plain names, one box per share`() {
        val uris = (1..2).map { Uri.parse("content://com.whatsapp.media/item/$it") }
        uris.forEach { shadowOf(context.contentResolver).registerInputStream(it, "bild".byteInputStream()) }
        assertEquals(2, Inbox.take(context, uris, "image/jpeg", "Keller"))
        assertEquals(listOf("bild", "bild", "Keller"), files().sortedBy { it.path }.map { it.readText() })
        assertEquals(1, File(context.filesDir, "inbox").listFiles()!!.size)
    }

    @Test fun `the app's own files and paths cannot be shared into it`() {
        val own = listOf("file:///data/data/ch.kpfront.app/shared_prefs/station.xml", "content://ch.kpfront.app.fileprovider/plan_cache/a.pdf",
            "content://0@ch.kpfront.app.fileprovider/plan_cache/a.pdf").map { Uri.parse(it) }
        assertEquals(0, Inbox.take(context, own, null, null))
        assertTrue(File(context.filesDir, "inbox").listFiles()!!.isEmpty())
    }

    @Test fun `a text alone is a share too`() {
        assertEquals(0, Inbox.take(context, emptyList(), null, "https://example.ch/a"))
        assertEquals("note", files().single().name)
    }
}
