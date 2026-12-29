// «Alarm» in the Atemschutz-Überwachung (src/lib/native/features.ts · TruppWatch): this phone rings
// when a Trupp is überfällig, also on silent, locked and offline, and shows the running clock.
//
// The page sends the whole picture on every change; it is kept in the preferences and everything
// follows from it (`apply`), also after a restart of the phone. The times are the page's, the
// alarms are the system's: they ring when the app is closed. Without the permission «Wecker und
// Erinnerungen» Android would ring up to an hour late, so then nothing is set and `allow` says so.
package ch.kpfront.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.View
import android.widget.RemoteViews
import androidx.activity.result.ActivityResult
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONArray
import org.json.JSONObject

data class Alarm(val trupp: String, val at: Long, val title: String)
data class Clock(val trupp: String, val name: String, val incident: String, val contact: Long, val due: Long, val others: Int, val started: Long = 0)

/** What the page last said, as kept. */
data class Watch(val alarms: List<Alarm>, val clock: Clock?) {
    companion object {
        val NOTHING = Watch(emptyList(), null)
        fun read(json: JSONObject): Watch {
            val alarms = json.optJSONArray("alarms") ?: JSONArray()
            return Watch(
                (0 until alarms.length()).map { alarms.getJSONObject(it) }.map { Alarm(it.getString("trupp"), it.getLong("at"), it.getString("title")) },
                json.optJSONObject("status")?.let {
                    Clock(it.getString("trupp"), it.getString("name"), it.optString("incident"), it.getLong("contact"), it.getLong("due"), it.optInt("others"), it.optLong("started"))
                },
            )
        }
    }
}

/** What to do about each alarm now. [rung] = the alarms that already rang, by Trupp. */
data class AlarmPlan(val set: List<Alarm>, val ringNow: List<Alarm>, val quiet: Set<String>)
/** An alarm the phone slept through (it was off) still rings this long after its time. */
const val MISSED_MS = 30 * 60_000L

fun planAlarms(before: Watch, now: Watch, rung: Map<String, Long>, restarted: Boolean, clock: Long): AlarmPlan {
    val wanted = now.alarms.associateBy { it.trupp }
    val known = before.alarms.mapTo(mutableSetOf()) { it.trupp }
    return AlarmPlan(
        set = now.alarms.filter { it.at > clock },
        // slept through, or the time moved over «now» before it came (a shorter interval, the page's clock)
        ringNow = now.alarms.filter {
            it.at in (clock - MISSED_MS)..clock && if (restarted) rung[it.trupp] != it.at else it.trupp in known && it.trupp !in rung
        },
        // a Kontakt moved the time ahead or the Trupp is out: a running alarm stops. Still overdue at
        // another second is still the same alarm.
        quiet = (known + rung.keys).filterTo(mutableSetOf()) { trupp -> wanted[trupp].let { it == null || it.at > clock } },
    )
}

@CapacitorPlugin(name = "TruppWatch", permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])])
class TruppWatch : Plugin() {
    /**
     * Asks once in the app's life. The page calls this again whenever the app comes back to the
     * front, and a second trip into Android's settings from there would never end; it offers the
     * settings itself when the answer is `denied`.
     */
    @PluginMethod fun allow(call: PluginCall) {
        if (prefs(context).getBoolean("asked", false)) return allowed(call)
        prefs(context).edit().putBoolean("asked", true).apply()
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsAsked")
        } else askExact(call)
    }
    @PermissionCallback private fun notificationsAsked(call: PluginCall) = askExact(call)

    /** Android has no dialog for exact alarms, only a page of its settings. */
    private fun askExact(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 31 || mayRing(context) || !mayShow(context)) return allowed(call)
        val page = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}"))
        try { startActivityForResult(call, page, "exactAsked") } catch (_: ActivityNotFoundException) { allowed(call) }
    }
    @ActivityCallback private fun exactAsked(call: PluginCall?, @Suppress("UNUSED_PARAMETER") result: ActivityResult) { call?.let(::allowed) }

    private fun allowed(call: PluginCall) {
        val show = mayShow(context)
        call.resolve(JSObject()
            .put("alarm", if (show && mayRing(context) && channelOn(context, ALARM)) "ok" else "denied")
            .put("status", if (show && channelOn(context, CLOCK)) "ok" else "denied"))
    }

    @PluginMethod fun set(call: PluginCall) {
        val watch = try { Watch.read(call.data) } catch (e: Exception) { return call.reject("Not a watch", "failed", e) }
        if (watch.alarms.isNotEmpty() && !(mayShow(context) && mayRing(context))) {
            // the clock may still run; the page hears that no alarm is set
            apply(context, watch.copy(alarms = emptyList()))
            return call.reject("Alarms are not allowed", "denied")
        }
        val lost = call.getObject("lost")
        if (lost != null) end(context, lost.optString("title"), lost.optString("text"))
        else if (!apply(context, watch)) return call.reject("Android did not take every alarm", "failed")
        if (watch.clock == null || clockShows()) return call.resolve()
        // The clock comes without a tap in the app, so this can be the first time anything wants to be shown.
        // Android asks once; after that the page says where the setting is.
        if (Build.VERSION.SDK_INT < 33 || !MainActivity.inFront || prefs(context).getBoolean("clockAsked", false)) return noClock(call)
        prefs(context).edit().putBoolean("clockAsked", true).apply()
        requestPermissionForAlias("notifications", call, "clockAsked")
    }
    @PermissionCallback private fun clockAsked(call: PluginCall) {
        if (!clockShows()) return noClock(call)
        apply(context, kept(context))
        call.resolve()
    }
    private fun clockShows() = mayShow(context) && channelOn(context, CLOCK)
    private fun noClock(call: PluginCall) = call.reject("The clock is off in the settings", "clock")

    override fun handleOnNewIntent(intent: Intent) {
        val trupp = OwnTap.take(context, intent, TRUPP) ?: return
        NotificationManagerCompat.from(context).cancel(trupp, ALARM_ID)
        notifyListeners("open", JSObject().put("trupp", trupp), true)
    }

    companion object {
        const val TRUPP = "ch.kpfront.app.trupp"
        const val AT = "ch.kpfront.app.at"
        const val ALARM = "ueberwachung"
        const val CLOCK = "ueberwachung-uhr"
        private const val ALARM_ID = 71
        private const val CLOCK_ID = 72
        private const val LOST_ID = 73
        /** a clock nobody renewed for this long says nothing any more */
        private const val CLOCK_MS = 8 * 3600_000L

        private fun prefs(context: Context) = context.getSharedPreferences("trupp-watch", Context.MODE_PRIVATE)
        private fun kept(context: Context) = prefs(context).getString("watch", null)
            ?.let { runCatching { Watch.read(JSONObject(it)) }.getOrNull() } ?: Watch.NOTHING
        private fun rung(context: Context) = JSONObject(prefs(context).getString("rung", null) ?: "{}")
            .let { json -> json.keys().asSequence().associateWith { json.getLong(it) } }

        fun mayRing(context: Context) = Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
        fun mayShow(context: Context) = NotificationManagerCompat.from(context).areNotificationsEnabled()
        private fun channelOn(context: Context, id: String): Boolean {
            channels(context)
            return NotificationManagerCompat.from(context).getNotificationChannelCompat(id)?.importance != NotificationManagerCompat.IMPORTANCE_NONE
        }

        fun clear(context: Context) = apply(context, Watch.NOTHING)

        /** The alarms end without anybody asking for it (the station ended the session): one sound at the
         *  alarm volume, if there was an alarm to lose. */
        @SuppressLint("MissingPermission") fun end(context: Context, title: String, text: String) {
            val had = kept(context).alarms.isNotEmpty()
            apply(context, Watch.NOTHING)
            if (!had || !mayShow(context)) return
            channels(context)
            val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), FIXED)
            NotificationManagerCompat.from(context).notify(LOST_ID, alarmNote(context, title, text).setContentIntent(open)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text)).build())
            AlarmSound.once(context)
        }

        /** Loud also on silent, readable on the lock screen. */
        private fun alarmNote(context: Context, title: String, text: String) = NotificationCompat.Builder(context, ALARM)
            .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, R.color.kp_red))
            .setContentTitle(title).setContentText(text)
            .setCategory(NotificationCompat.CATEGORY_ALARM).setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(sound(context), AudioManager.STREAM_ALARM).setVibrate(BUZZ)
            .setAutoCancel(true)
        /** After a restart of the phone or a changed permission: set again what the page last said. */
        fun restore(context: Context) = apply(context, kept(context), restarted = true)

        /** Whether every alarm of [now] is set. */
        @Synchronized fun apply(context: Context, now: Watch, restarted: Boolean = false): Boolean {
            val before = kept(context)
            val rang = rung(context)
            val time = System.currentTimeMillis()
            val plan = planAlarms(before, now, rang, restarted, time)
            val alarms = context.getSystemService(AlarmManager::class.java)
            val shown = NotificationManagerCompat.from(context)
            before.alarms.forEach { alarms.cancel(ringIntent(context, it)) }
            plan.quiet.forEach { shown.cancel(it, ALARM_ID) }
            if (now.alarms.isNotEmpty()) shown.cancel(LOST_ID)
            // Overdue and not to ring now: somebody knows of it already, an answer or the page itself. Without this
            // the next picture would take it for an alarm that never came. `ring` notes the others.
            val settled = now.alarms.filter { it.trupp !in plan.quiet && (it.trupp in rang || it.at <= time && it !in plan.ringNow) }
            val written = prefs(context).edit().putString("watch", json(now)).putString("rung", JSONObject(settled.associate { it.trupp to it.at }).toString()).commit()
            // «Wecker»: rings on time also in the phone's deep sleep
            val taken = plan.set.map {
                // refused: the permission went meanwhile, or the app has too many alarms. The others still count.
                mayRing(context) && runCatching {
                    alarms.setAlarmClock(AlarmManager.AlarmClockInfo(it.at, open(context, it.trupp)), ringIntent(context, it))
                }.isSuccess
            }
            plan.ringNow.forEach { ring(context, it) }
            if (plan.ringNow.isNotEmpty()) listen(context, 0)
            showClock(context, now.clock, time)
            return written && taken.all { it }
        }

        private fun json(watch: Watch) = JSONObject()
            .put("alarms", JSONArray(watch.alarms.map { JSONObject().put("trupp", it.trupp).put("at", it.at).put("title", it.title) }))
            .put("status", watch.clock?.let {
                JSONObject().put("trupp", it.trupp).put("name", it.name).put("incident", it.incident).put("contact", it.contact)
                    .put("due", it.due).put("others", it.others).put("started", it.started)
            }).toString()

        /** The alarm's time came: only if the page still wants exactly this one. Does it ring? */
        @Synchronized fun due(context: Context, trupp: String, at: Long) =
            kept(context).alarms.firstOrNull { it.trupp == trupp && it.at == at }?.let { ring(context, it) } ?: false

        /** The next Kontakt is due: the clock turns amber. */
        fun clockDue(context: Context) = showClock(context, kept(context).clock, System.currentTimeMillis())

        @SuppressLint("MissingPermission") private fun ring(context: Context, alarm: Alarm): Boolean {
            if (!mayShow(context)) return false
            channels(context)
            prefs(context).edit().putString("rung", JSONObject(rung(context) + (alarm.trupp to alarm.at)).toString()).commit()
            val open = open(context, alarm.trupp)
            val note = alarmNote(context, alarm.title, context.getString(R.string.watch_overdue))
                .setWhen(alarm.at).setShowWhen(true).setUsesChronometer(true)
                // one notice each: folded together, their «Ton aus» is three taps away
                .setGroup("alarm-${alarm.trupp}")
                .setContentIntent(open)
                .addAction(0, context.getString(R.string.watch_open), open)
                .addAction(0, context.getString(R.string.watch_quiet), PendingIntent.getService(context, 0, truppIntent(context, WatchQuiet::class.java, QUIET, alarm), FIXED))
                .build()
            // rings until somebody answers it
            note.flags = note.flags or Notification.FLAG_INSISTENT
            NotificationManagerCompat.from(context).notify(alarm.trupp, ALARM_ID, note)
            return true
        }
        /** Is an alarm still waiting for an answer? */
        fun standing(context: Context) = context.getSystemService(NotificationManager::class.java).activeNotifications.any { it.id == ALARM_ID }
        /** Has `AlarmSound` look in [ms] (Android: 5 s at least) whether the alarm is heard. */
        fun listen(context: Context, ms: Long) {
            if (!mayRing(context)) return
            val again = PendingIntent.getBroadcast(context, 0, Intent(context, WatchReceiver::class.java).setAction(LISTEN), FIXED)
            context.getSystemService(AlarmManager::class.java).setAlarmClock(AlarmManager.AlarmClockInfo(System.currentTimeMillis() + ms, null), again)
        }
        fun quiet(context: Context, trupp: String) = NotificationManagerCompat.from(context).cancel(trupp, ALARM_ID)

        @SuppressLint("MissingPermission") private fun showClock(context: Context, clock: Clock?, now: Long) {
            val shown = NotificationManagerCompat.from(context)
            val alarms = context.getSystemService(AlarmManager::class.java)
            val turn = PendingIntent.getBroadcast(context, 0, Intent(context, WatchReceiver::class.java).setAction(CLOCK_DUE), FIXED)
            alarms.cancel(turn)
            if (clock == null || !mayShow(context) || now - clock.contact > CLOCK_MS) return shown.cancel(CLOCK_ID)
            channels(context)
            val late = now >= clock.due
            val others = if (clock.others == 0) null else context.resources.getQuantityString(R.plurals.watch_others, clock.others, clock.others)
            val note = NotificationCompat.Builder(context, CLOCK)
                .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, if (late) R.color.kp_amber else R.color.kp_red))
                .setContentTitle(context.getString(if (late) R.string.watch_clock_due else R.string.watch_clock, clock.name))
                .setContentText(listOfNotNull(others, clock.incident.ifBlank { null }).joinToString(" · "))
                .setCategory(NotificationCompat.CATEGORY_STOPWATCH).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true).setOnlyAlertOnce(true).setSilent(true)
                .setWhen(clock.contact).setShowWhen(true).setUsesChronometer(true)
                .setTimeoutAfter(CLOCK_MS - (now - clock.contact))
                .setContentIntent(open(context, clock.trupp))
                // Android 16: a chip with the running time in the status bar, first on the lock screen
                .setRequestPromotedOngoing(true)
            // Android promotes only its own layout; before 16 ours has the big time
            if (Build.VERSION.SDK_INT < 36) note.setStyle(NotificationCompat.DecoratedCustomViewStyle())
                .setCustomContentView(clockView(context, R.layout.watch_clock, clock, late, now))
                .setCustomBigContentView(clockView(context, R.layout.watch_clock_big, clock, late, now).apply {
                    setTextViewText(R.id.clock_incident, clock.incident)
                    if (clock.started > 0) setChronometer(R.id.clock_started, onSince(clock.started, now), null, true)
                    else setViewVisibility(R.id.clock_started, View.GONE)
                    if (others == null) setViewVisibility(R.id.clock_others, View.GONE) else setTextViewText(R.id.clock_others, others)
                })
            shown.notify(CLOCK_ID, note.build())
            // without it the clock only does not turn amber by itself
            if (!late && mayRing(context)) runCatching { alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, clock.due, turn) }
        }

        /** The name and one big time since the last Kontakt, as on the iPhone's lock screen. */
        private fun clockView(context: Context, layout: Int, clock: Clock, late: Boolean, now: Long) = RemoteViews(context.packageName, layout).apply {
            setTextViewText(R.id.clock_name, clock.name)
            setTextViewText(R.id.clock_label, context.getString(if (late) R.string.watch_label_due else R.string.watch_label))
            setChronometer(R.id.clock_time, onSince(clock.contact, now), null, true)
            if (late) for (part in intArrayOf(R.id.clock_time, R.id.clock_label)) setTextColor(part, ContextCompat.getColor(context, R.color.kp_amber))
        }
        /** A time of day on the clock that runs since the phone started, which `Chronometer` counts from. */
        private fun onSince(at: Long, now: Long) = SystemClock.elapsedRealtime() - (now - at)

        private const val FIXED = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val LOUD: AudioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        private val BUZZ = longArrayOf(0, 800, 400, 800, 400, 800, 1200)
        private fun sound(context: Context) = Uri.parse("android.resource://${context.packageName}/raw/kp_alarm")

        /** The data makes one intent per Trupp. */
        private fun truppIntent(context: Context, to: Class<*>, action: String, alarm: Alarm) = Intent(context, to).setAction(action)
            .setData(Uri.fromParts("trupp", alarm.trupp, null)).putExtra(TRUPP, alarm.trupp).putExtra(AT, alarm.at)
        private fun ringIntent(context: Context, alarm: Alarm) =
            PendingIntent.getBroadcast(context, 0, truppIntent(context, WatchReceiver::class.java, RING, alarm), FIXED)
        /** How long until the next Trupp's alarm. */
        fun untilNext(context: Context) = System.currentTimeMillis().let { now -> kept(context).alarms.map { it.at - now }.filter { it > 0 }.minOrNull() }
        private fun open(context: Context, trupp: String): PendingIntent {
            val intent = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW)
                .setData(Uri.fromParts("trupp", trupp, null)).putExtra(TRUPP, trupp).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            return PendingIntent.getActivity(context, 0, OwnTap.sign(context, intent), FIXED)
        }

        private fun channels(context: Context) {
            if (Build.VERSION.SDK_INT < 26) return
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(ALARM, context.getString(R.string.watch_channel), NotificationManager.IMPORTANCE_HIGH).apply {
                description = context.getString(R.string.watch_channel_text)
                // the alarm volume, not the ringer: silent does not silence it
                setSound(sound(context), LOUD)
                enableVibration(true)
                vibrationPattern = BUZZ
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            })
            manager.createNotificationChannel(NotificationChannel(CLOCK, context.getString(R.string.watch_clock_channel), NotificationManager.IMPORTANCE_LOW).apply {
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setShowBadge(false)
            })
        }

        const val RING = "ch.kpfront.app.RING"
        const val QUIET = "ch.kpfront.app.QUIET"
        const val CLOCK_DUE = "ch.kpfront.app.CLOCK_DUE"
        const val LISTEN = "ch.kpfront.app.LISTEN"
    }
}

/** «Ton aus». No broadcast: Android holds that one back while `AlarmSound` still uses the last. */
class WatchQuiet : Service() {
    override fun onStartCommand(intent: Intent?, flags: Int, id: Int): Int {
        intent?.getStringExtra(TruppWatch.TRUPP)?.let { TruppWatch.quiet(this, it) }
        stopSelf(id)
        return START_NOT_STICKY
    }
    override fun onBind(intent: Intent?) = null
}

/** The system's half: an alarm's time, a restarted phone, a changed permission. */
class WatchReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // killed while it left its station: that one's alarms neither ring nor come back
        if (StationAddress.leaving(context)) { TruppWatch.clear(context); return }
        val trupp = intent.getStringExtra(TruppWatch.TRUPP)
        when (intent.action) {
            // Android shows the notice a moment later: `standing` does not know it yet
            TruppWatch.RING -> if (trupp != null && TruppWatch.due(context, trupp, intent.getLongExtra(TruppWatch.AT, 0))) sound(context)
            TruppWatch.CLOCK_DUE -> TruppWatch.clockDue(context)
            TruppWatch.LISTEN -> if (TruppWatch.standing(context)) sound(context)
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> TruppWatch.restore(context)
        }
    }

    private fun sound(context: Context) {
        val hold = goAsync()
        AlarmSound.untilAnswered(context) { hold?.finish() }
    }
}

/**
 * The alarm's sound where the notification has none: a Xiaomi on «Lautlos» only vibrates, although
 * the channel plays at the alarm volume (Redmi Note 11, 24.12.2026). So first listen whether anything
 * plays at that volume, and play it here only if not. No foreground service: the broadcast that
 * called may run for a minute, so it sounds for [ROUND_MS] and an alarm of the system starts the next round.
 * What it hears can be another app's alarm, and a message can end the notice's sound: it listens again
 * every round until somebody answers.
 */
object AlarmSound {
    private const val HEAR_MS = 1000L
    private const val ROUND_MS = 20_000L
    private const val STEP_MS = 100L
    private val main = Handler(Looper.getMainLooper())

    /** Sounds in rounds until no alarm stands any more. [done] ends the broadcast. */
    fun untilAnswered(context: Context, done: () -> Unit) {
        // set at the start: Android runs no alarm sooner than 5 s ahead. After this round, or it would hear it.
        TruppWatch.listen(context, HEAR_MS + ROUND_MS + 500)
        ifUnheard(context, done) {
            // the next Trupp's alarm waits until this broadcast ends
            val round = minOf(ROUND_MS, TruppWatch.untilNext(context) ?: ROUND_MS)
            val player = if (inCall(context)) null else player(context)?.apply { isLooping = true; start() }
            // the notice's own sound can start later than HEAR_MS (Redmi, 24.12.2026): then this one ends
            poll(round, { !TruppWatch.standing(context) || sounding(context) > 1 }) {
                player?.release()
                done()
            }
        }
    }
    /** Not into somebody's ear during a phone call: that round stays silent. The app's own recording
     *  looks like a call over the network. */
    private fun inCall(context: Context) = when (context.getSystemService(AudioManager::class.java).mode) {
        AudioManager.MODE_NORMAL -> false
        AudioManager.MODE_IN_COMMUNICATION -> !MainActivity.inFront
        else -> true
    }
    /** One sound, for a notice that wants no answer. */
    fun once(context: Context) = ifUnheard(context, {}) {
        player(context)?.apply { setOnCompletionListener { it.release() }; start() }
    }

    private fun ifUnheard(context: Context, heard: () -> Unit, play: () -> Unit) {
        if (Build.VERSION.SDK_INT < 26) return heard()
        poll(HEAR_MS, { sounding(context) > 0 }) { if (it) heard() else play() }
    }
    /** How many sounds play at the alarm volume now, of all apps. */
    internal fun sounding(context: Context) = if (Build.VERSION.SDK_INT < 26) 0 else context.getSystemService(AudioManager::class.java)
        .activePlaybackConfigurations.count { it.audioAttributes.usage == AudioAttributes.USAGE_ALARM }
    private fun player(context: Context) = MediaPlayer.create(context, R.raw.kp_alarm, TruppWatch.LOUD, AudioManager.AUDIO_SESSION_ID_GENERATE)

    /** Asks [until] on the main thread for [ms] at most; [then] hears whether it came true. */
    private fun poll(ms: Long, until: () -> Boolean, then: (Boolean) -> Unit) {
        if (until()) then(true) else if (ms <= 0) then(false) else main.postDelayed({ poll(ms - STEP_MS, until, then) }, STEP_MS)
    }
}
