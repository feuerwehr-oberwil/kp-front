package ch.kpfront.app

import android.app.AlarmManager
import android.app.Application
import android.app.NotificationManager
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Looper
import android.webkit.WebView
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowAlarmManager
import org.robolectric.shadows.ShadowContentResolver

@RunWith(RobolectricTestRunner::class)
class StationTest {
    @Test fun `a left station is gone at once and the next one waits for the clean-up`() {
        val app = RuntimeEnvironment.getApplication()
        StationAddress.save(app, "https://front.example.ch", "Musterdorf")
        StationAddress.leave(app)
        // also if the app is killed here
        assertNull(StationAddress.chosen(app))
        assertNull(StationAddress.name(app))
        assertFalse(StationWipe.finished(app))
        StationAddress.left(app)
        assertTrue(StationWipe.finished(app))
    }

    @Test fun `killed while it leaves, the next start still clears alarms and shares`() {
        val app = RuntimeEnvironment.getApplication()
        StationAddress.save(app, "https://front.example.ch", "Musterdorf")
        val at = System.currentTimeMillis() + 60_000
        TruppWatch.apply(app, Watch(listOf(Alarm("1", at, "Trupp 1")), null))
        Inbox.take(app, emptyList(), null, "Notiz")
        StationAddress.leave(app)
        StationWipe.start(app, WebView(app))
        assertFalse(TruppWatch.due(app, "1", at))
        assertFalse(File(app.filesDir, "inbox").exists())
    }

    @Test fun `killed while it leaves, no alarm rings or comes back before the next start`() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        val alarms = shadowOf(app.getSystemService(AlarmManager::class.java))
        val shown = shadowOf(app.getSystemService(NotificationManager::class.java))
        val at = System.currentTimeMillis() + 60_000
        for (sent in listOf(Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, at), Intent(Intent.ACTION_BOOT_COMPLETED))) {
            StationAddress.save(app, "https://front.example.ch", "Musterdorf")
            TruppWatch.apply(app, Watch(listOf(Alarm("1", at, "Trupp 1")), null))
            assertEquals(1, alarms.scheduledAlarms.size)
            StationAddress.leave(app)
            WatchReceiver().onReceive(app, sent)
            assertEquals(sent.action, 0, shown.size())
            assertEquals(sent.action, 0, alarms.scheduledAlarms.size)
            StationAddress.left(app)
        }
    }

    @Test fun `the station's folder is given back before another station can be taken`() {
        val app = RuntimeEnvironment.getApplication()
        leaveWithFolder(app)
        assertTrue(app.contentResolver.persistedUriPermissions.isEmpty())
        assertTrue(StationWipe.finished(app))
    }

    @Test @Config(shadows = [KeepsGrants::class]) fun `a folder that stays holds the next station back`() {
        val app = RuntimeEnvironment.getApplication()
        leaveWithFolder(app)
        assertFalse(StationWipe.finished(app))
    }
    private fun leaveWithFolder(app: Application) {
        app.contentResolver.takePersistableUriPermission(Uri.parse("content://com.android.externalstorage.documents/tree/primary%3APl%C3%A4ne"),
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        StationAddress.leave(app)
        StationWipe.start(app, WebView(app))
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test fun `another server on the station's host opens outside the app`() {
        val o = "https://front.example.ch:8443"
        listOf("https://front.example.ch/", "https://front.example.ch:9000/x", "http://front.example.ch:8443/", "https://FRONT.example.ch:9000/")
            .forEach { assertTrue(it, StationRoutes.neighbour(o, it)) }
        // the app's own page, and what Capacitor decides
        listOf("$o/", "$o/api/media/1", "https://www.example.ch/", "blob:$o/1", "tel:118").forEach { assertFalse(it, StationRoutes.neighbour(o, it)) }
    }

    @Test fun `a sleeping station gets 45 seconds to wake`() {
        var now = 0L
        var asked = 0
        val answer = whileItWakes({ now }, { now += it }) { if (++asked < 4) throw Asleep() else "Musterdorf" }
        assertEquals("Musterdorf", answer)
        assertEquals(9_000L, now)
        now = 0
        assertThrows(Asleep::class.java) { whileItWakes({ now }, { now += it }) { throw Asleep() } }
        assertEquals(45_000L, now)
        // any other answer counts at once
        assertThrows(IllegalStateException::class.java) { whileItWakes({ now }, { fail() }) { error("not KP Front") } }
    }

    @Test fun `a station is an https origin and nothing else`() {
        assertEquals("https://front.example.ch", StationAddress.origin(" https://Front.Example.ch/ "))
        assertEquals("https://front.example.ch", StationAddress.origin("https://front.example.ch:443"))
        assertEquals("https://front.example.ch:8473", StationAddress.origin("https://front.example.ch:8473"))
        listOf("", "front.example.ch", "http://front.example.ch", "https://front.example.ch/x", "https://front.example.ch?a", "https://front.example.ch#a",
            "https://user@front.example.ch", "https://localhost", "https://a.localhost", "file:///data/x", "javascript:alert(1)", "https://")
            .forEach { assertNull(it, StationAddress.origin(it)) }
    }

    @Test fun `a personal link given with the station opens once, and only a page of the app`() {
        StationStart.at("/crew#abcdefghijklmnopqrstuvwxyz")
        assertEquals("/crew#abcdefghijklmnopqrstuvwxyz", StationStart.take())
        assertNull(StationStart.take())
        listOf(null, "", "crew", "/", "/karte", "/crew/../api/crew/me", "/crew?x=1#a", "/crewx", "/%2e%2e/api", "/crew#a/../b", ".evil.example/", "@evil.example/")
            .forEach { StationStart.at(it); assertNull(it, StationStart.take()) }
    }

    @Test fun `the network answers the api of the station and nothing else of it`() {
        fun source(url: String, document: Boolean = false, origin: String = "https://front.example.ch") = StationRoutes.source(origin, url, document)
        val o = "https://front.example.ch"
        assertEquals(Source.NETWORK, source("$o/api/config"))
        assertEquals(Source.NETWORK, source("$o/api/incidents?x=1"))
        assertEquals(Source.SHELL, source(o, document = true))
        assertEquals(Source.SHELL, source("$o/?kpn=1", document = true))
        assertEquals(Source.SHELL, source("$o/besuche/12", document = true))
        assertEquals(Source.FILE, source("$o/assets/index-abc.js"))
        assertEquals(Source.FILE, source("$o/sw.js?a=/api/b"))
        assertEquals(Source.SHELL, source("$o/apiary"))
        // a document of the API would run at the page's origin
        assertEquals(Source.REFUSED, source("$o/api/media/1", document = true))
        assertEquals(Source.CAPACITOR, source("$o/_capacitor_file_/data/x.pdf"))
        // other servers are the network's, also those that only look alike
        listOf("https://front.example.ch.evil.ch/api/x", "https://front.example.ch:444/x", "http://front.example.ch/x", "https://wmts.geo.admin.ch/1.png")
            .forEach { assertEquals(it, Source.NETWORK, source(it)) }
        // no station chosen: nothing leaves the device
        assertEquals(Source.REFUSED, source("https://localhost/api/config", origin = StationAddress.NONE))
    }

    @Test fun `a name from outside is only a name`() {
        assertEquals("passwd", safeFileName("../../etc/passwd", "x"))
        assertEquals("a.pdf", safeFileName("C:\\tmp\\a.pdf", "x"))
        assertEquals("hidden", safeFileName(".hidden", "x"))
        assertEquals("x", safeFileName("../..", "x"))
        assertEquals("x", safeFileName(null, "x"))
        assertEquals(120, safeFileName("ä".repeat(300) + ".pdf", "x").length)
    }
}

/** Android refuses to give a folder back. */
@Implements(ContentResolver::class)
class KeepsGrants : ShadowContentResolver() {
    @Implementation override fun releasePersistableUriPermission(uri: Uri, modeFlags: Int) = throw SecurityException("no")
}
