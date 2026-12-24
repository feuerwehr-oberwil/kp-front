// The notice for work that stays on the phone (features.ts · Unsent): the person left the app and some
// entries are not sent yet. The page says how many when the app is left, and again every 2 s while it
// still runs; this decides when the phone says so.
//
// The web view stops a page 60 s after the app is left (Redmi Note 11, 24.12.2026), and until then the
// page goes on sending. So the notice waits that long. Left without a network it comes once more when
// the network is back: only the open app can send. Both are silent, as on the iPhone.
package ch.kpfront.app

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
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

/** What waits, over all Einsätze of the account; a tap opens [incident], if there is one. */
data class Waiting(val incident: String?, val count: Int, val title: String, val text: String)

@CapacitorPlugin(name = "Unsent")
class Unsent : Plugin() {
    /** Without `notice`, with nothing left or with nobody signed in there is no notice, and one that shows goes. */
    @PluginMethod fun set(call: PluginCall) {
        val notice = call.getObject("notice")
        val count = call.getInt("count") ?: 0
        apply(context, if (notice == null || count <= 0 || Account.current(context) == null) null
            else Waiting(call.getString("incident"), count, notice.optString("title"), notice.optString("text")))
        call.resolve()
    }

    /** A tap on the notice, also when it started the app. */
    override fun handleOnNewIntent(intent: Intent) {
        val incident = OwnTap.take(context, intent, INCIDENT) ?: return
        notifyListeners("open", JSObject().put("incident", incident), true)
    }

    companion object {
        private const val INCIDENT = "ch.kpfront.app.incident"
        private const val CHANNEL = "nicht-gesendet"
        private const val ID = 75
        private const val PAGE_STOPS_MS = 61_000L
        /** when the app was left; null in the open app, and once the notice was due */
        private var leftAt: Long? = null
        private var planned = false
        private const val FIXED = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        private fun prefs(context: Context) = context.getSharedPreferences("unsent", Context.MODE_PRIVATE)
        /** They belong to one person: null when somebody else is there, or nobody. */
        private fun kept(context: Context) = prefs(context).getString("waiting", null)
            ?.takeIf { prefs(context).getString("account", null) == Account.current(context) }
            ?.let(::JSONObject)?.let { Waiting(it.optString("incident").ifEmpty { null }, it.getInt("count"), it.getString("title"), it.getString("text")) }

        /** Nothing waits any more. Whether that is written. */
        @Synchronized fun clear(context: Context): Boolean {
            quiet(context)
            return prefs(context).edit().clear().commit()
        }

        @Synchronized fun apply(context: Context, now: Waiting?) {
            if (now == null) { clear(context); return }
            prefs(context).edit().putString("waiting", JSONObject().put("incident", now.incident).put("count", now.count)
                .put("title", now.title).put("text", now.text).toString()).putString("account", Account.current(context)).apply()
            plan(context)
        }

        /** The app is out of sight. The page says what waits just before this or just after. */
        @Synchronized fun left(context: Context) {
            leftAt = System.currentTimeMillis()
            planned = false
            if (kept(context) != null) plan(context)
        }

        /** The person is in the app again, where its own sign says it. The next time it is left, the page says anew. */
        @Synchronized fun back(context: Context) {
            leftAt = null
            clear(context)
        }

        /** Once per absence: set again near its time, an alarm moves to 5 s from then, and so on with every call. */
        private fun plan(context: Context) {
            val at = (leftAt ?: return) + PAGE_STOPS_MS
            if (planned) return
            planned = true
            val alarms = context.getSystemService(AlarmManager::class.java)
            // without «Wecker und Erinnerungen» it can come some minutes late
            if (TruppWatch.mayRing(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, dueIntent(context))
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, dueIntent(context))
        }

        private fun quiet(context: Context) {
            planned = false
            context.getSystemService(AlarmManager::class.java).cancel(dueIntent(context))
            WhenOnline.UNSENT.cancel(context)
            NotificationManagerCompat.from(context).cancel(ID)
        }

        /** The page stopped with work left. With a network the station did not answer, and a second notice
         *  could not say when it does. */
        @Synchronized fun due(context: Context) {
            leftAt = null
            show(context)
            if (kept(context) != null && !WhenOnline.online(context)) WhenOnline.UNSENT.wait(context)
        }

        @SuppressLint("MissingPermission") @Synchronized fun show(context: Context) {
            val waiting = kept(context) ?: run { clear(context); return }
            if (MainActivity.inFront || !TruppWatch.mayShow(context)) return
            if (Build.VERSION.SDK_INT >= 26) context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(R.string.unsent_channel), NotificationManager.IMPORTANCE_LOW))
            // the data keeps it apart from the app's other intents
            val open = PendingIntent.getActivity(context, 0, OwnTap.sign(context, Intent(context, MainActivity::class.java)).setAction(Intent.ACTION_VIEW)
                .setData(Uri.fromParts("unsent", waiting.incident.orEmpty(), null)).putExtra(INCIDENT, waiting.incident).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), FIXED)
            NotificationManagerCompat.from(context).notify(ID, NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, R.color.kp_red))
                .setContentTitle(waiting.title).setContentText(waiting.text).setStyle(NotificationCompat.BigTextStyle().bigText(waiting.text))
                .setCategory(NotificationCompat.CATEGORY_STATUS).setPriority(NotificationCompat.PRIORITY_LOW).setContentIntent(open).setAutoCancel(true).build())
        }

        private fun dueIntent(context: Context) = PendingIntent.getBroadcast(context, 0, Intent(context, UnsentReceiver::class.java), FIXED)
    }
}

/** The time after which the page of an app that was left stands still. */
class UnsentReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Unsent.due(context)
}
