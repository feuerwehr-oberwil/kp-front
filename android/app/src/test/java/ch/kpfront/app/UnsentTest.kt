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
import org.junit.Assert.assertFalse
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
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        StationAddress.save(app, "https://kp.example.ch", null)
        signIn("anna")
        network(false)
    }

    @Test fun `it comes when the page of the left app stops, and goes when the person is back`() {
        Unsent.apply(app, work(3))
        assertTrue("nothing while the app is open", alarms.isEmpty())
        Unsent.left(app, closed = false)
        assertNull(shown)
        assertEquals(1, alarms.size)
        timeIsUp()
        assertEquals("3 Einträge sind noch nicht gesendet", shown.extras.getString("android.title"))
        assertEquals(listOf(1), jobs)
        Unsent.back(app)
        assertNull(shown)
        assertTrue(jobs.isEmpty())
    }

    @Test fun `all sent in the last minute says nothing`() {
        Unsent.apply(app, work(3))
        Unsent.left(app, closed = false)
        Unsent.apply(app, null)
        assertTrue(alarms.isEmpty())
        timeIsUp()
        assertNull(shown)
    }

    @Test fun `a closed app says it at once`() {
        Unsent.apply(app, work(1))
        Unsent.left(app, closed = true)
        assertNotNull(shown)
    }

    @Test fun `it comes again once with the network, with a sound`() {
        Unsent.apply(app, work(2))
        Unsent.left(app, closed = true)
        app.getSystemService(NotificationManager::class.java).cancelAll()
        Unsent.online(app)
        assertNotNull(shown)
        assertFalse(quiet())
    }

    @Test fun `with a network there is no second one`() {
        network(true)
        Unsent.apply(app, work(2))
        Unsent.left(app, closed = true)
        assertNotNull(shown)
        assertTrue(jobs.isEmpty())
    }

    @Test fun `the same work makes one sound, more work another`() {
        fun leaveWith(count: Int) { Unsent.apply(app, work(count)); Unsent.left(app, closed = true) }
        leaveWith(2)
        assertFalse(quiet())
        Unsent.back(app)
        leaveWith(2)
        assertTrue(quiet())
        Unsent.back(app)
        leaveWith(3)
        assertFalse(quiet())
    }
    /** how NotificationCompat marks a silent notice */
    private fun quiet() = shown.group == "silent"

    @Test fun `somebody else does not see it`() {
        Unsent.apply(app, work(2))
        Unsent.left(app, closed = true)
        signIn("beat")
        Unsent.online(app)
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
