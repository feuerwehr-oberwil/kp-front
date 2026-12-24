package ch.kpfront.app

import android.net.Uri
import android.util.Base64
import android.webkit.CookieManager
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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

    @Test fun `a share belongs to the account that was signed in`() {
        Inbox.take(context, emptyList(), null, "für Anna", "anna")
        Inbox.take(context, emptyList(), null, "für alle")
        val (annas, open) = File(context.filesDir, "inbox").listFiles()!!.sortedBy { it.name }
        assertEquals(listOf(true, false, false), listOf("anna", "beat", null).map { Inbox.belongs(annas, it) })
        assertEquals(listOf(true, true, false), listOf("anna", "beat", null).map { Inbox.belongs(open, it) })
    }

    @Test fun `the account comes from the session's cookies`() {
        fun token(sub: String) = "e30." + Base64.encodeToString("{\"sub\":\"$sub\",\"n\":\"ä?~\"}".toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING) + ".x"
        assertEquals("anna", Account.named("kp-front-prefs=a%3D; access_token=${token("anna")}; refresh_token=${token("anna")}"))
        assertEquals("the first one ends after minutes", "anna", Account.named("refresh_token=${token("anna")}"))
        assertNull(Account.named("incident_link=${token("guest")}"))
        assertNull(Account.named("access_token=broken"))
        assertNull(Account.named(null))
    }

    @Test fun `signed out without a network, the cookies name nobody any more`() {
        StationAddress.save(context, "https://kp.example.ch", null)
        CookieManager.getInstance().setCookie("https://kp.example.ch", "access_token=e30.${Base64.encodeToString("{\"sub\":\"anna\"}".toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP)}.x")
        assertEquals("anna", Account.current(context))
        StationAddress.signedOut(context, true)
        assertNull(Account.current(context))
        StationAddress.signedOut(context, false)
        assertEquals("anna", Account.current(context))
    }

    @Test fun `a text alone is a share too`() {
        assertEquals(0, Inbox.take(context, emptyList(), null, "https://example.ch/a"))
        assertEquals("note", files().single().name)
    }
}
