package ch.kpfront.app

import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowAlarmManager
import org.robolectric.shadows.ShadowMediaPlayer
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
class TruppWatchTest {
    private val context: Application = RuntimeEnvironment.getApplication()
    private val alarms get() = shadowOf(context.getSystemService(AlarmManager::class.java))
    private val shown get() = shadowOf(context.getSystemService(NotificationManager::class.java))
    private val now = System.currentTimeMillis()
    private fun alarm(trupp: String, minutes: Int) = Alarm(trupp, now + minutes * 60_000L, "Trupp $trupp")
    private fun clock(minutesAgo: Int) = (now - minutesAgo * 60_000L).let { Clock("1", "Trupp 1", "Brand", it, it + 300_000, 2) }
    private fun planned(action: String) = alarms.scheduledAlarms.filter { shadowOf(it.operation).savedIntent.action == action }
    private fun rings() = planned(TruppWatch.RING).onEach { assertNotNull(it.alarmClockInfo) }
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

    @Test @Config(shadows = [FullAlarmManager::class]) fun `an alarm Android refuses is said, and the others are set`() {
        assertFalse(TruppWatch.apply(context, Watch(listOf(alarm("1", 99), alarm("2", 4)), clock(1))))
        assertEquals(listOf(now + 4 * 60_000L), rings().map { it.alarmClockInfo!!.triggerTime })
        assertTrue(TruppWatch.apply(context, Watch(listOf(alarm("2", 4)), clock(1))))
    }

    @Test fun `only a tap on the app's own notice names a Trupp`() {
        val late = alarm("1", 0)
        TruppWatch.apply(context, Watch(listOf(late), null))
        TruppWatch.due(context, "1", late.at)
        val own = shadowOf(ringing("1").contentIntent).savedIntent
        assertNull("another app", OwnTap.take(context, Intent().putExtra(TruppWatch.TRUPP, "1"), TruppWatch.TRUPP))
        assertEquals("1", OwnTap.take(context, own, TruppWatch.TRUPP))
        assertNull("only once", OwnTap.take(context, own, TruppWatch.TRUPP))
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

    @Test fun `where the notification is mute the app sounds until somebody answers`() {
        val late = alarm("1", 0)
        var player: MediaPlayer? = null
        ShadowMediaPlayer.setMediaInfoProvider { ShadowMediaPlayer.MediaInfo(60_000, 0) }
        ShadowMediaPlayer.setCreateListener { made, _ -> player = made }
        fun pass(seconds: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))
        fun sounds() = player?.let { shadowOf(it).state } == ShadowMediaPlayer.State.STARTED
        TruppWatch.apply(context, Watch(listOf(late), null))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, late.at))
        pass(2)
        assertTrue(sounds())
        assertEquals("the next round is set while this one sounds", 1, planned(TruppWatch.LISTEN).size)
        pass(20)
        assertFalse(sounds())
        WatchReceiver().onReceive(context, Intent(TruppWatch.LISTEN))
        pass(2)
        assertTrue(sounds())
        TruppWatch.quiet(context, "1")
        pass(1)
        assertFalse("«Ton aus» ends it at once", sounds())
        WatchReceiver().onReceive(context, Intent(TruppWatch.LISTEN))
        pass(2)
        assertFalse("and nothing starts it again", sounds())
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

    @Test fun `a time that moves by seconds neither ends an alarm nor loses one`() {
        fun picture(vararg at: Long) = Watch(at.mapIndexed { i, it -> Alarm("${i + 1}", it, "Trupp") }, null)
        TruppWatch.apply(context, picture(now - 1000, now + 3000))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, now - 1000))
        TruppWatch.apply(context, picture(now - 6000, now - 2000))
        assertNotNull("still overdue", ringing("1"))
        assertNotNull("its time jumped over now", ringing("2"))
        TruppWatch.quiet(context, "1")
        TruppWatch.apply(context, picture(now - 1000, now - 2000))
        assertNull("answered stays answered", ringing("1"))
    }

    @Test fun `the app's sound ends when the notice's own one comes late`() {
        val late = alarm("1", 0)
        val audio = shadowOf(context.getSystemService(AudioManager::class.java))
        var player: MediaPlayer? = null
        ShadowMediaPlayer.setMediaInfoProvider { ShadowMediaPlayer.MediaInfo(60_000, 0) }
        ShadowMediaPlayer.setCreateListener { made, _ -> player = made }
        fun pass(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        TruppWatch.apply(context, Watch(listOf(late), null))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, late.at))
        pass(1500)
        audio.setActivePlaybackConfigurationsFor(listOf(TruppWatch.LOUD))
        pass(1000)
        assertEquals("alone it goes on", ShadowMediaPlayer.State.STARTED, shadowOf(player!!).state)
        audio.setActivePlaybackConfigurationsFor(listOf(TruppWatch.LOUD, TruppWatch.LOUD))
        pass(300)
        assertEquals(ShadowMediaPlayer.State.END, shadowOf(player!!).state)
        assertNotNull(ringing("1"))
    }

    @Test fun `it listens again although something sounds`() {
        shadowOf(context.getSystemService(AudioManager::class.java)).setActivePlaybackConfigurationsFor(listOf(TruppWatch.LOUD))
        TruppWatch.apply(context, Watch(listOf(alarm("1", 0)), null))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, alarm("1", 0).at))
        assertEquals(1, planned(TruppWatch.LISTEN).size)
    }

    @Test fun `«Ton aus» of the notice ends it`() {
        TruppWatch.apply(context, Watch(listOf(alarm("1", 0)), null))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, alarm("1", 0).at))
        ringing("1").actions[1].actionIntent.send()
        shadowOf(Looper.getMainLooper()).idle()
        Robolectric.buildService(WatchQuiet::class.java, shadowOf(context).nextStartedService).create().startCommand(0, 1)
        assertNull(ringing("1"))
    }

    @Test fun `an answered alarm stays quiet when the Einsatz is opened again`() {
        val late = Watch(listOf(alarm("1", -1), alarm("2", 5)), null)
        TruppWatch.apply(context, Watch.NOTHING)
        TruppWatch.apply(context, late)
        // any change of another Trupp brings the next picture
        TruppWatch.apply(context, late.copy(alarms = listOf(alarm("1", -1), alarm("2", 6))))
        assertNull(ringing("1"))
        // a Kontakt starts it anew
        TruppWatch.apply(context, Watch(listOf(alarm("1", 5)), null))
        TruppWatch.apply(context, Watch(listOf(alarm("1", 0)), null))
        assertNotNull(ringing("1"))
    }

    @Test fun `an alarm of an older picture stays quiet`() {
        TruppWatch.apply(context, Watch(listOf(alarm("1", 6)), null))
        WatchReceiver().onReceive(context, Intent(TruppWatch.RING).putExtra(TruppWatch.TRUPP, "1").putExtra(TruppWatch.AT, now))
        assertNull(ringing("1"))
    }

    @Test fun `a restarted phone sets them again and rings a missed one once`() {
        TruppWatch.apply(context, Watch(listOf(alarm("1", 100), alarm("2", 89), alarm("3", 4)), clock(3)))
        // the phone was off for 94 minutes: all kept times lie that much earlier
        val prefs = context.getSharedPreferences("trupp-watch", Context.MODE_PRIVATE)
        val kept = org.json.JSONObject(prefs.getString("watch", null)!!)
        kept.getJSONArray("alarms").let { list -> (0 until 3).map(list::getJSONObject).forEach { it.put("at", it.getLong("at") - 94 * 60_000L) } }
        prefs.edit().putString("watch", kept.toString()).commit()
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

    @Test fun `a first picture with a Trupp long overdue shows the amber clock at once and sounds nothing`() {
        TruppWatch.apply(context, Watch(listOf(alarm("1", -30)), clock(36)))
        val running = shown.getNotification(72)
        assertEquals("Trupp 1 – Kontakt fällig", running.extras.getString(Notification.EXTRA_TITLE))
        assertEquals(context.getColor(R.color.kp_amber), running.color)
        assertEquals(clock(36).contact, running.`when`)
        assertTrue(running.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER))
        assertNull(ringing("1"))
        assertTrue(alarms.scheduledAlarms.isEmpty())
    }
}

/** Android takes no alarm more than an hour ahead: stands for the one over its limit. */
@Implements(AlarmManager::class)
class FullAlarmManager : ShadowAlarmManager() {
    @Implementation override fun setAlarmClock(info: AlarmManager.AlarmClockInfo, operation: android.app.PendingIntent) {
        check(info.triggerTime < System.currentTimeMillis() + 3600_000L) { "Maximum limit of concurrent alarms 500 reached" }
        super.setAlarmClock(info, operation)
    }
}
