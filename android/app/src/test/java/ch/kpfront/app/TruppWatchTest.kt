package ch.kpfront.app

import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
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
class TruppWatchTest {
    private val context: Application = RuntimeEnvironment.getApplication()
    private val alarms get() = shadowOf(context.getSystemService(AlarmManager::class.java))
    private val shown get() = shadowOf(context.getSystemService(NotificationManager::class.java))
    private val now = System.currentTimeMillis()
    private fun alarm(trupp: String, minutes: Int) = Alarm(trupp, now + minutes * 60_000L, "Trupp $trupp")
    private fun clock(minutesAgo: Int) = (now - minutesAgo * 60_000L).let { Clock("1", "Trupp 1", "Brand", it, it + 300_000, 2) }
    private fun rings() = alarms.scheduledAlarms.filter { it.alarmClockInfo != null }
    private fun ringing(trupp: String) = shown.getNotification(trupp, 71)

    @Before fun mayRing() {
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
    }

    @Test fun `exactly the alarms of the last picture are set`() {
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6), alarm("2", 4)), null))
        assertEquals(setOf(now + 6 * 60_000L, now + 4 * 60_000L), rings().map { it.alarmClockInfo!!.triggerTime }.toSet())
        TruppWatch.apply(context, Watch(listOf(alarm("1", 9)), null))
        assertEquals(listOf(now + 9 * 60_000L), rings().map { it.alarmClockInfo!!.triggerTime })
        TruppWatch.clear(context)
        assertTrue(rings().isEmpty())
    }

    @Test fun `it rings until somebody answers and a Kontakt ends it`() {
        val late = alarm("1", 0)
        TruppWatch.apply(context, Watch(listOf(late), null))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, late.at))
        val note = ringing("1")
        assertNotNull(note)
        assertTrue(note.flags and Notification.FLAG_INSISTENT != 0)
        assertEquals(android.media.AudioAttributes.USAGE_ALARM,
            context.getSystemService(NotificationManager::class.java).getNotificationChannel(TruppWatch.ALARM).audioAttributes.usage)
        // the same picture again leaves it ringing, a new time ends it
        TruppWatch.apply(context, Watch(listOf(late), null))
        assertNotNull(ringing("1"))
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6)), null))
        assertNull(ringing("1"))
    }

    @Test fun `a refused session ends the alarms with one sound and a word`() {
        TruppWatch.end(context, "Alarm beendet", "Bitte neu anmelden.")
        assertNull("nothing was planned", shown.getNotification(73))
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6)), clock(1)))
        TruppWatch.end(context, "Alarm beendet", "Bitte neu anmelden.")
        assertTrue(rings().isEmpty())
        assertNull("the clock", shown.getNotification(72))
        assertEquals(0, shown.getNotification(73).flags and Notification.FLAG_INSISTENT)
        TruppWatch.clear(context)
        assertNotNull("the page's own empty picture follows", shown.getNotification(73))
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6)), null))
        assertNull(shown.getNotification(73))
    }

    @Test fun `an alarm of an older picture stays quiet`() {
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6)), null))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, now))
        assertNull(ringing("1"))
    }

    @Test fun `a restarted phone sets them again and rings a missed one once`() {
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6), alarm("2", -5), alarm("3", -90)), clock(3)))
        context.getSystemService(NotificationManager::class.java).cancelAll()
        WatchReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertEquals(1, rings().size)
        assertNotNull(ringing("2"))
        assertNull(ringing("3"))
        assertNotNull(shown.getNotification(72))
        TruppWatch.quiet(context, "2")
        WatchReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertNull(ringing("2"))
    }

    @Test fun `without the permission nothing is promised`() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6)), null))
        assertTrue(alarms.scheduledAlarms.isEmpty())
    }

    @Test fun `the clock counts from the last Kontakt and says when the next is due`() {
        TruppWatch.apply(context, Watch(emptyList(), clock(3)))
        val running = shown.getNotification(72)
        assertEquals(clock(3).contact, running.`when`)
        assertTrue(running.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER))
        assertEquals("Trupp 1 – seit Kontakt", running.extras.getString(Notification.EXTRA_TITLE))
        TruppWatch.apply(context, Watch(emptyList(), clock(5)))
        assertEquals("Trupp 1 – Kontakt fällig", shown.getNotification(72).extras.getString(Notification.EXTRA_TITLE))
        TruppWatch.clear(context)
        assertNull(shown.getNotification(72))
    }
}
