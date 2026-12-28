// The open Wiedervorlagen of the Einsatz as notifications of the phone (features.ts · Notices): they
// come on time with the app closed and without a network. The page sends all of them every time one
// changes. In the open app its own line and tone say it, and the phone shows nothing.
package ch.kpfront.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONArray
import org.json.JSONObject

/** [said] = its time came: shown here, or by the page that was open. */
data class Notice(val id: String, val at: Long, val title: String, val text: String, val said: Boolean = false)

@CapacitorPlugin(name = "Notices", permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])])
class Notices : Plugin() {
    /** Only a tap that sets a time may call it. Android itself stops asking after two refusals. */
    @PluginMethod fun allow(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "asked")
        } else asked(call)
    }
    @PermissionCallback private fun asked(call: PluginCall) = call.resolve(JSObject().put("allowed", TruppWatch.mayShow(context)))

    @PluginMethod fun set(call: PluginCall) {
        val items = try { read(call.getArray("items") ?: JSONArray()) } catch (e: Exception) { return call.reject("Not a list", "failed", e) }
        // the page is still there for a moment after the sign-out
        apply(context, if (Account.current(context) == null) emptyList() else items)
        call.resolve()
    }

    companion object {
        const val DUE = "ch.kpfront.app.NOTICE"
        const val CHANNEL = "wiedervorlage"
        private const val ID = 74
        /** Android takes 500 alarms of one app; the next ones first */
        private const val MOST = 60
        private const val FIXED = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        private fun prefs(context: Context) = context.getSharedPreferences("notices", Context.MODE_PRIVATE)
        private fun kept(context: Context) = prefs(context).getString("items", null)
            ?.let { runCatching { read(JSONArray(it)) }.getOrNull() } ?: emptyList()
        private fun read(json: JSONArray) = (0 until json.length()).map { json.getJSONObject(it) }.map {
            Notice(it.getString("id"), it.getLong("at"), it.optString("title"), it.optString("text"), it.optBoolean("said"))
        }
        private fun keep(context: Context, items: List<Notice>) = prefs(context).edit().putString("items", JSONArray(items.map {
            JSONObject().put("id", it.id).put("at", it.at).put("title", it.title).put("text", it.text).put("said", it.said)
        }).toString()).putString("account", Account.current(context)).commit()

        /** The app leaves its station: none is left. Whether that is written. */
        fun clear(context: Context) = apply(context, emptyList())

        /** Exactly these from now on. What the phone already shows stays while its Wiedervorlage is open. */
        @Synchronized fun apply(context: Context, now: List<Notice>): Boolean {
            val time = System.currentTimeMillis()
            val alarms = context.getSystemService(AlarmManager::class.java)
            val stay = now.map { it.id to it.at }.toSet()
            val before = kept(context)
            for (old in before) {
                alarms.cancel(dueIntent(context, old.id))
                if (old.id to old.at !in stay) NotificationManagerCompat.from(context).cancel(old.id, ID)
            }
            // a time that is over: the open page says it. One the phone still had to say (without the exact
            // time it can be late) comes now.
            val waits = before.filter { !it.said }.map { it.id }.toSet()
            val written = keep(context, now.sortedBy { it.at }.map { it.copy(said = it.at <= time && (MainActivity.inFront || it.id !in waits)) })
            catchUp(context, time)
            return written
        }

        /** After a restart of the phone: the alarms again, and what came due while it was off. */
        @Synchronized fun restore(context: Context, time: Long = System.currentTimeMillis()) {
            catchUp(context, time)
        }
        private fun catchUp(context: Context, time: Long) {
            kept(context).filter { !it.said && it.at <= time }.forEach { due(context, it.id) }
            plan(context, time)
        }

        private fun plan(context: Context, time: Long) {
            val alarms = context.getSystemService(AlarmManager::class.java)
            for (item in kept(context).filter { it.at > time }.take(MOST)) {
                val intent = dueIntent(context, item.id)
                // without «Wecker und Erinnerungen» it can come some minutes late
                if (TruppWatch.mayRing(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.at, intent)
                else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.at, intent)
            }
        }

        @Synchronized @SuppressLint("MissingPermission") fun due(context: Context, id: String) {
            val items = kept(context)
            val item = items.firstOrNull { it.id == id && !it.said } ?: return
            // they belong to one person: signed out, or somebody else is there
            if (prefs(context).getString("account", null) != Account.current(context)) { clear(context); return }
            keep(context, items.map { if (it.id == id) it.copy(said = true) else it })
            if (MainActivity.inFront || !TruppWatch.mayShow(context)) return
            if (Build.VERSION.SDK_INT >= 26) context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(R.string.notice_channel), NotificationManager.IMPORTANCE_HIGH))
            val app = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), FIXED)
            NotificationManagerCompat.from(context).notify(item.id, ID, NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, R.color.kp_red))
                .setContentTitle(item.title).setContentText(item.text).setStyle(NotificationCompat.BigTextStyle().bigText(item.text))
                .setCategory(NotificationCompat.CATEGORY_REMINDER).setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL).setWhen(item.at).setShowWhen(true)
                .setContentIntent(app).setAutoCancel(true).build())
        }

        // the data makes one intent per Wiedervorlage
        private fun dueIntent(context: Context, id: String) = PendingIntent.getBroadcast(context, 0,
            Intent(context, NoticeReceiver::class.java).setAction(DUE).setData(Uri.fromParts("notice", id, null)), FIXED)
    }
}

/** The system's half: a time that came, a restarted phone, a changed permission. */
class NoticeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Notices.DUE) intent.data?.schemeSpecificPart?.let { Notices.due(context, it) }
        else Notices.restore(context)
    }
}
