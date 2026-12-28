package ch.kpfront.app

import android.app.AlarmManager
import android.app.Application
import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.util.Base64
import android.webkit.CookieManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowAlarmManager

@RunWith(RobolectricTestRunner::class)
class NoticesTest {
    private val context: Application = RuntimeEnvironment.getApplication()
    private val alarms get() = shadowOf(context.getSystemService(AlarmManager::class.java)).scheduledAlarms
    private fun shown(id: String) = shadowOf(context.getSystemService(NotificationManager::class.java)).getNotification(id, 74)
    private val now = System.currentTimeMillis()
    private fun notice(id: String, minutes: Int) = Notice(id, now + minutes * 60_000L, "Wiedervorlage", "Text $id")
    private fun restart(minutes: Int) = Notices.restore(context, now + minutes * 60_000L)

    @Before fun mayShow() {
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        Notices.clear(context)
    }

    @Test fun `exactly the open ones are set`() {
        Notices.apply(context, listOf(notice("a", 5), notice("b", 9), notice("over", -1)))
        assertEquals(setOf(now + 5 * 60_000L, now + 9 * 60_000L), alarms.map { it.triggerAtMs }.toSet())
        Notices.apply(context, listOf(notice("b", 9)))
        assertEquals(listOf(now + 9 * 60_000L), alarms.map { it.triggerAtMs })
    }

    @Test fun `a notice stays while its Wiedervorlage is open and goes when it is done`() {
        val a = notice("a", 5)
        Notices.apply(context, listOf(a, notice("b", 9)))
        NoticeReceiver().onReceive(context, Intent(Notices.DUE).setData(Uri.fromParts("notice", "a", null)))
        assertNotNull(shown("a"))
        assertNull(shown("b"))
        Notices.apply(context, listOf(a, notice("c", 20)))
        assertNotNull(shown("a"))
        Notices.apply(context, listOf(notice("c", 20)))
        assertNull(shown("a"))
    }

    @Test fun `a late one comes although the page sends a new list`() {
        Notices.apply(context, listOf(notice("a", 0).copy(at = System.currentTimeMillis() + 40)))
        Thread.sleep(60)
        Notices.apply(context, listOf(notice("a", 0), notice("new", -3)))
        assertNotNull(shown("a"))
        assertNull("the page that sends it for the first time says it", shown("new"))
    }

    @Test fun `it comes only for the account it was made for`() {
        fun signIn(sub: String) = CookieManager.getInstance().setCookie("https://kp.example.ch",
            "access_token=e30.${Base64.encodeToString("{\"sub\":\"$sub\"}".toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP)}.x")
        StationAddress.save(context, "https://kp.example.ch", null)
        signIn("anna")
        Notices.apply(context, listOf(notice("a", 5), notice("b", 9)))
        Notices.due(context, "a")
        assertNotNull(shown("a"))
        signIn("beat")
        Notices.due(context, "b")
        assertNull(shown("b"))
        assertNull("Anna's goes too", shown("a"))
        assertTrue(alarms.isEmpty())
    }

    @Test fun `what came due while the phone was off is shown once after the start`() {
        Notices.apply(context, listOf(notice("a", 5)))
        restart(30)
        assertNotNull(shown("a"))
        context.getSystemService(NotificationManager::class.java).cancelAll()
        restart(31)
        assertNull(shown("a"))
    }
}
