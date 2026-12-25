package ch.kpfront.app

import android.app.AlarmManager
import android.app.Application
import android.app.NotificationManager
import android.app.job.JobScheduler
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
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
import org.robolectric.shadows.ShadowNetworkCapabilities

private val app: Application get() = RuntimeEnvironment.getApplication()
private val jobs get() = app.getSystemService(JobScheduler::class.java).allPendingJobs.map { it.id }

/** Whether the phone reaches the internet. Its VPN says yes either way. */
private fun network(on: Boolean) {
    val manager = app.getSystemService(ConnectivityManager::class.java)
    val can = ShadowNetworkCapabilities.newInstance()
    shadowOf(can).addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    shadowOf(can).addTransportType(NetworkCapabilities.TRANSPORT_VPN)
    if (on) shadowOf(can).addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
    shadowOf(manager).setNetworkCapabilities(manager.activeNetwork, can)
}

@RunWith(RobolectricTestRunner::class)
class UnsentTest {
    private val alarms get() = shadowOf(app.getSystemService(AlarmManager::class.java)).scheduledAlarms
    private val shown get() = shadowOf(app.getSystemService(NotificationManager::class.java)).getNotification(75)
    private fun work(count: Int) = Waiting("e1", count, "$count Einträge sind noch nicht gesendet", "Zimmerbrand")
    private fun signIn(sub: String) = CookieManager.getInstance().setCookie("https://kp.example.ch",
        "access_token=e30.${Base64.encodeToString("{\"sub\":\"$sub\"}".toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP)}.x")
    private fun timeIsUp() = UnsentReceiver().onReceive(app, Intent())

    @Before fun signedIn() {
        Unsent.back(app)
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        StationAddress.save(app, "https://kp.example.ch", null)
        signIn("anna")
        network(false)
    }

    /** The app is left with [count] entries unsent, and its page stops. */
    private fun leaveWith(count: Int) { Unsent.left(app); Unsent.apply(app, work(count)); timeIsUp() }

    @Test fun `it comes when the page of the left app stops, and goes when the person is back`() {
        Unsent.left(app)
        Unsent.apply(app, work(3))
        val at = alarms.single().triggerAtMs
        Thread.sleep(5)
        Unsent.apply(app, work(2))
        assertEquals("the page says it every 2 s", at, alarms.single().triggerAtMs)
        app.getSystemService(AlarmManager::class.java).cancelAll()
        Unsent.apply(app, work(2))
        assertTrue("set once: Android moves one that is set again near its time", alarms.isEmpty())
        assertNull(shown)
        timeIsUp()
        assertEquals("2 Einträge sind noch nicht gesendet", shown.extras.getString("android.title"))
        assertEquals(listOf(1), jobs)
        Unsent.back(app)
        assertNull(shown)
        assertTrue(jobs.isEmpty())
        Unsent.left(app)
        assertTrue("the last absence says nothing about this one", alarms.isEmpty())
    }

    @Test fun `the page may say it before the app counts as left`() {
        Unsent.apply(app, work(3))
        assertTrue(alarms.isEmpty())
        Unsent.left(app)
        assertEquals(1, alarms.size)
    }

    @Test fun `all sent in the last minute says nothing, an entry stored late still counts`() {
        Unsent.left(app)
        Unsent.apply(app, work(3))
        Unsent.apply(app, null)
        assertTrue(alarms.isEmpty())
        Unsent.apply(app, work(1))
        assertEquals(1, alarms.size)
    }

    @Test fun `it comes again once with the network`() {
        leaveWith(2)
        app.getSystemService(NotificationManager::class.java).cancelAll()
        Unsent.show(app)
        assertNotNull(shown)
    }

    @Test fun `with a network there is no second one`() {
        network(true)
        leaveWith(2)
        assertNotNull(shown)
        assertTrue(jobs.isEmpty())
    }

    @Test fun `somebody else does not see it`() {
        leaveWith(2)
        signIn("beat")
        Unsent.show(app)
        assertNull(shown)
        assertTrue(jobs.isEmpty())
    }
}

@RunWith(RobolectricTestRunner::class)
class PushTokenTest {
    private var answers = mutableListOf<(Boolean) -> Unit>()
    private val heard = mutableListOf<Boolean>()

    @Before fun firebase() { PushToken.delete = { answers += it } }

    @Test fun `without a network the deletion is kept, and a new registration waits for it`() {
        network(false)
        PushToken.forget(app) { heard += it }
        PushToken.settle(app) { heard += it }
        assertEquals(listOf(false, false), heard)
        assertEquals(listOf(2), jobs)
        assertTrue(answers.isEmpty())
        network(true)
        PushToken.settle(app) { heard += it }
        answers.single()(true)
        assertEquals(true, heard.last())
        assertTrue(jobs.isEmpty())
        PushToken.settle(app) { heard += it }
        assertEquals("nothing left to delete", 1, answers.size)
        assertEquals(true, heard.last())
    }

    @Test fun `two that ask share one deletion, and a failed one stays owed`() {
        network(true)
        PushToken.forget(app) { heard += it }
        PushToken.settle(app) { heard += it }
        answers.single()(false)
        assertEquals(listOf(false, false), heard)
        assertEquals(listOf(2), jobs)
        PushToken.settle(app) { heard += it }
        answers[1](true)
        assertEquals(true, heard.last())
    }
}
