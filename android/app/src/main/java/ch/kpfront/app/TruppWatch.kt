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
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.provider.Settings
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
data class Clock(val trupp: String, val name: String, val incident: String, val contact: Long, val due: Long, val others: Int)

/** What the page last said, as kept. */
data class Watch(val alarms: List<Alarm>, val clock: Clock?) {
    companion object {
        val NOTHING = Watch(emptyList(), null)
        fun read(json: JSONObject): Watch {
            val alarms = json.optJSONArray("alarms") ?: JSONArray()
            return Watch(
                (0 until alarms.length()).map { alarms.getJSONObject(it) }.map { Alarm(it.getString("trupp"), it.getLong("at"), it.getString("title")) },
                json.optJSONObject("status")?.let {
                    Clock(it.getString("trupp"), it.getString("name"), it.optString("incident"), it.getLong("contact"), it.getLong("due"), it.optInt("others"))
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
    return AlarmPlan(
        set = now.alarms.filter { it.at > clock },
        ringNow = if (restarted) now.alarms.filter { it.at in (clock - MISSED_MS)..clock && rung[it.trupp] != it.at } else emptyList(),
        // a Kontakt moved the time or the Trupp is out: a running alarm stops
        quiet = (before.alarms.map { it.trupp } + rung.keys).filterTo(mutableSetOf()) { wanted[it]?.at != rung[it] },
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
        if (lost != null) end(context, lost.optString("title"), lost.optString("text")) else apply(context, watch)
        call.resolve()
    }

    override fun handleOnNewIntent(intent: Intent) {
        val trupp = intent.getStringExtra(TRUPP) ?: return
        intent.removeExtra(TRUPP)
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
        }

        /** Loud also on silent, readable on the lock screen. */
        private fun alarmNote(context: Context, title: String, text: String) = NotificationCompat.Builder(context, ALARM)
            .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, R.color.kp_red))
            .setContentTitle(title).setContentText(text)
            .setCategory(NotificationCompat.CATEGORY_ALARM).setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(sound(context), android.media.AudioManager.STREAM_ALARM).setVibrate(BUZZ)
            .setAutoCancel(true)
        /** After a restart of the phone or a changed permission: set again what the page last said. */
        fun restore(context: Context) = apply(context, kept(context), restarted = true)

        @Synchronized fun apply(context: Context, now: Watch, restarted: Boolean = false) {
            val before = kept(context)
            val rang = rung(context)
            val time = System.currentTimeMillis()
            val plan = planAlarms(before, now, rang, restarted, time)
            val alarms = context.getSystemService(AlarmManager::class.java)
            val shown = NotificationManagerCompat.from(context)
            before.alarms.forEach { alarms.cancel(ringIntent(context, it)) }
            plan.quiet.forEach { shown.cancel(it, ALARM_ID) }
            if (now.alarms.isNotEmpty()) shown.cancel(LOST_ID)
            prefs(context).edit().putString("watch", json(now)).putString("rung", JSONObject(rang.filterKeys { it !in plan.quiet }).toString()).commit()
            // «Wecker»: rings on time also in the phone's deep sleep
            if (mayRing(context)) plan.set.forEach {
                alarms.setAlarmClock(AlarmManager.AlarmClockInfo(it.at, open(context, it.trupp)), ringIntent(context, it))
            }
            plan.ringNow.forEach { ring(context, it) }
            showClock(context, now.clock, time)
        }

        private fun json(watch: Watch) = JSONObject()
            .put("alarms", JSONArray(watch.alarms.map { JSONObject().put("trupp", it.trupp).put("at", it.at).put("title", it.title) }))
            .put("status", watch.clock?.let {
                JSONObject().put("trupp", it.trupp).put("name", it.name).put("incident", it.incident).put("contact", it.contact)
                    .put("due", it.due).put("others", it.others)
            }).toString()

        /** The alarm's time came: only if the page still wants exactly this one. */
        fun due(context: Context, trupp: String, at: Long) {
            kept(context).alarms.firstOrNull { it.trupp == trupp && it.at == at }?.let { ring(context, it) }
        }
        /** The next Kontakt is due: the clock turns amber. */
        fun clockDue(context: Context) = showClock(context, kept(context).clock, System.currentTimeMillis())

        @SuppressLint("MissingPermission") private fun ring(context: Context, alarm: Alarm) {
            if (!mayShow(context)) return
            channels(context)
            prefs(context).edit().putString("rung", JSONObject(rung(context) + (alarm.trupp to alarm.at)).toString()).commit()
            val open = open(context, alarm.trupp)
            val note = alarmNote(context, alarm.title, context.getString(R.string.watch_overdue))
                .setWhen(alarm.at).setShowWhen(true).setUsesChronometer(true)
                .setContentIntent(open)
                .addAction(0, context.getString(R.string.watch_open), open)
                .addAction(0, context.getString(R.string.watch_quiet), broadcast(context, QUIET, alarm))
                .build()
            // rings until somebody answers it
            note.flags = note.flags or Notification.FLAG_INSISTENT
            NotificationManagerCompat.from(context).notify(alarm.trupp, ALARM_ID, note)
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
                .build()
            shown.notify(CLOCK_ID, note)
            if (!late && mayRing(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, clock.due, turn)
        }

        private const val FIXED = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        private val BUZZ = longArrayOf(0, 800, 400, 800, 400, 800, 1200)
        private fun sound(context: Context) = Uri.parse("android.resource://${context.packageName}/raw/kp_alarm")

        private fun broadcast(context: Context, action: String, alarm: Alarm): PendingIntent {
            // the data makes one intent per Trupp
            val intent = Intent(context, WatchReceiver::class.java).setAction(action)
                .setData(Uri.fromParts("trupp", alarm.trupp, null)).putExtra(TRUPP, alarm.trupp).putExtra(AT, alarm.at)
            return PendingIntent.getBroadcast(context, 0, intent, FIXED)
        }
        private fun ringIntent(context: Context, alarm: Alarm) = broadcast(context, RING, alarm)
        private fun open(context: Context, trupp: String): PendingIntent {
            val intent = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW)
                .setData(Uri.fromParts("trupp", trupp, null)).putExtra(TRUPP, trupp).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            return PendingIntent.getActivity(context, 0, intent, FIXED)
        }

        private fun channels(context: Context) {
            if (Build.VERSION.SDK_INT < 26) return
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(ALARM, context.getString(R.string.watch_channel), NotificationManager.IMPORTANCE_HIGH).apply {
                description = context.getString(R.string.watch_channel_text)
                // the alarm volume, not the ringer: silent does not silence it
                setSound(sound(context), AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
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
    }
}

/** The system's half: an alarm's time, «Ton aus», a restarted phone, a changed permission. */
class WatchReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val trupp = intent.getStringExtra(TruppWatch.TRUPP)
        when (intent.action) {
            TruppWatch.RING -> trupp?.let { TruppWatch.due(context, it, intent.getLongExtra(TruppWatch.AT, 0)) }
            TruppWatch.QUIET -> trupp?.let { TruppWatch.quiet(context, it) }
            TruppWatch.CLOCK_DUE -> TruppWatch.clockDue(context)
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> TruppWatch.restore(context)
        }
    }
}
