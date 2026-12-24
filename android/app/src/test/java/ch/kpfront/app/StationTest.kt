package ch.kpfront.app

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
