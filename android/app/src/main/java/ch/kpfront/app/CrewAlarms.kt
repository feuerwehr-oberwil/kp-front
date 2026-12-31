// The alarm of the crew on this phone: it rings at the alarm volume, also on silent, locked and with the app
// closed, until somebody answers, takes «Ton aus» or a minute is over. Then it stays as a silent notice with
// the same two answers. Nothing here needs the page or the network.
//
// `CrewRing` plays the sound itself, so it knows that it sounds. Where that does not work (Android refuses the service, or
// «Bitte nicht stören» mutes alarms) the notice does it: Android plays its channel's sound again and again, and
// lets it through once the member allowed that. Whether it sounds then nobody can tell, so only the player counts as rung.
//
// Before the first unlock after a restart the phone cannot open a push. It rings with a general text then.
package ch.kpfront.app

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.UUID
import org.json.JSONObject

/** The sounds both apps ship (scripts/crew-sounds.mjs); Gradle copies them to res/raw. */
object CrewSounds {
    const val FIRST = "pager"
    val files = linkedMapOf("pager" to R.raw.crew_pager, "siren" to R.raw.crew_siren, "horn" to R.raw.crew_horn, "bell" to R.raw.crew_bell, "buzzer" to R.raw.crew_buzzer)
    val names = mapOf("pager" to R.string.crew_sound_pager, "siren" to R.string.crew_sound_siren, "horn" to R.string.crew_sound_horn,
        "bell" to R.string.crew_sound_bell, "buzzer" to R.string.crew_sound_buzzer)

    fun player(context: Context, id: String): MediaPlayer? =
        MediaPlayer.create(context, files.getValue(id), TruppWatch.LOUD, AudioManager.AUDIO_SESSION_ID_GENERATE)
}

object CrewAlarms {
    const val RING_MS = 60_000L
    private const val RING_ID = 81
    private const val OPEN_ID = 82
    private const val MESSAGE_ID = 83
    /** the messages and the alarms that no longer ring */
    const val NOTICES = "crew-notices"
    /** the ring while the service makes the sound: it needs the whole screen, and no second sound */
    const val SCREEN = "crew-screen"
    private const val RINGS = "crew-alarm-"
    /** extra of a tap: the alarm's id, or `MESSAGE` */
    const val OPEN = "ch.kpfront.app.crew"
    const val MESSAGE = "message"
    /** extra of a button: the ring it ends */
    const val TOKEN = "ch.kpfront.app.crew.ring"
    private const val FIXED = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    private val BUZZ = longArrayOf(0, 800, 400, 800, 400, 800, 1200)

    /** A push. False = not for the crew. */
    @Synchronized fun receive(context: Context, data: Map<String, String>, now: Long = System.currentTimeMillis()): Boolean {
        val open = CrewStore.unlocked(context)
        val push = CrewPush.read(data, if (open) CrewStore.key(context) else null) ?: return false
        // signed out, or this station is left: the sender does not know it yet
        if (!CrewStore.active(context)) return true
        val muted = CrewStore.muted(context)
        if (push.content == null) {
            // awake already: it stands beside the one that rings
            if (!muted) if (CrewStore.ringing(context) == null) ring(context, null, now) else show(context, general(context, now))
            return true
        }
        val known = CrewStore.alarm(context, push.id)
        val rings = CrewStore.ringing(context)?.takeIf { it.id == push.id }
        val move = push.move(known, rings?.rev ?: -1, CrewStore.serverTime(context))
        if (move == CrewPush.Move.NOTHING) return true
        if (move == CrewPush.Move.MESSAGE) { if (!muted) message(context, push); return true }
        val alarm = push.alarm(context, known, now)
        // new words for the alarm that rings, whose sound and receipt stay its own
        val words = rings != null && (push.kind == "update" || move == CrewPush.Move.SHOW)
        if (rings != null && !words) quiet(context, rings.token)
        when {
            // the sender does not know yet that this phone is switched off: it only stands in the app
            muted -> { CrewStore.keep(context, alarm); CrewSync.receipt(context, push.id, push.rev, now, false) }
            words -> {
                CrewStore.keep(context, alarm)
                CrewScreen.renew()
                post(context, rings!!, again = true)
                CrewSync.receipt(context, push.id, push.rev, now, false)
            }
            move == CrewPush.Move.RING -> { CrewStore.keep(context, alarm.copy(rangAt = null)); ring(context, push, now) }
            else -> {
                CrewStore.keep(context, alarm)
                show(context, alarm, aloud = move == CrewPush.Move.STAND_DOWN)
                CrewSync.receipt(context, push.id, push.rev, now, false)
            }
        }
        CrewPhone.tell("alarm", push.id)
        return true
    }

    /** The member's switch for this phone. Off = no ring and no notice; what arrives stands in the app. */
    @Synchronized fun mute(context: Context, muted: Boolean) {
        CrewStore.muted(context, muted)
        if (!muted) return
        quiet(context)
        hide(context)
    }

    /** [push] null = the general alarm. */
    private fun ring(context: Context, push: CrewPush?, now: Long) {
        // the one before ends here and stays as a notice
        quiet(context)
        val ring = CrewRinging(UUID.randomUUID().toString(), push?.id.orEmpty(), push?.rev ?: 0, now, SystemClock.elapsedRealtime() + RING_MS + 5_000, CrewStore.boot(context))
        CrewStore.ring(context, ring)
        // still open from the alarm before: Android does not start it again, and its buttons must answer this one
        CrewScreen.renew()
        channels(context)
        CrewRing.raise(context)
        // ends the ring also when Android ends this app meanwhile
        val alarms = context.getSystemService(AlarmManager::class.java)
        val end = SystemClock.elapsedRealtime() + RING_MS + 2_000
        if (TruppWatch.mayRing(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, end, quietIntent(context, ring))
        else alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, end, quietIntent(context, ring))
        val served = CrewRing.may(context) && runCatching {
            ContextCompat.startForegroundService(context, Intent(context, CrewRing::class.java).putExtra(TOKEN, ring.token))
        }.isSuccess
        if (served) return
        if (TruppWatch.mayShow(context)) aloud(context, ring) else quiet(context, ring.token)
    }

    /** The notice makes the sound of [ring]. ⚠️ Android does not say whether it does, so it never counts as rung. */
    @Synchronized fun aloud(context: Context, ring: CrewRinging) {
        if (CrewStore.ringing(context)?.token != ring.token) return
        val loud = ring.copy(loud = true)
        CrewStore.ring(context, loud)
        post(context, loud)
    }

    /** The tone of [ring] is there. */
    @Synchronized fun sounded(context: Context, ring: CrewRinging) {
        if (CrewStore.ringing(context)?.token != ring.token) return
        val alarm = stored(context, ring) ?: return
        CrewStore.keep(context, alarm.copy(rangAt = System.currentTimeMillis(), rung = ring.rev))
        CrewSync.receipt(context, ring.id, ring.rev, ring.since, true)
        CrewPhone.tell("alarm", alarm.id)
    }

    private fun stored(context: Context, ring: CrewRinging) = if (ring.id.isEmpty() || !CrewStore.unlocked(context)) null else CrewStore.alarm(context, ring.id)
    private fun general(context: Context, at: Long) = CrewAlarm("", 0, "alarm", context.getString(R.string.crew_unreadable), receivedAt = at)
    /** What [ring] shows. */
    fun shown(context: Context, ring: CrewRinging) = stored(context, ring) ?: general(context, ring.since)

    /** The ringing notice. [again]: new words for the one that rings, whose sound goes on. */
    @SuppressLint("MissingPermission") private fun post(context: Context, ring: CrewRinging, again: Boolean = false) {
        if (TruppWatch.mayShow(context)) NotificationManagerCompat.from(context).notify(RING_ID, ringNote(context, ring, again))
    }

    /** No sound any more; the alarm that rang stays as a silent notice. [token]: only that ring, null = whatever rings. */
    @Synchronized fun quiet(context: Context, token: String? = null) = end(context, token, true)
    private fun end(context: Context, token: String?, stays: Boolean) {
        val ring = CrewStore.ring(context)?.takeIf { token == null || it.token == token } ?: return
        CrewStore.ring(context, null)
        context.getSystemService(AlarmManager::class.java).cancel(quietIntent(context, ring))
        // it never sounded for sure
        if (stored(context, ring)?.let { it.rung < ring.rev } == true) CrewSync.receipt(context, ring.id, ring.rev, ring.since, false)
        if (stays) show(context, shown(context, ring))
        CrewRing.end(ring.token)
        CrewRing.volumeBack(context)
        NotificationManagerCompat.from(context).cancel(RING_ID)
        CrewScreen.renew()
    }

    /** The app is open: the general alarm said what it had to say. */
    @Synchronized fun opened(context: Context) {
        CrewStore.ringing(context)?.takeIf { it.id.isEmpty() }?.let { end(context, it.token, false) }
        NotificationManagerCompat.from(context).cancel("", OPEN_ID)
    }

    /**
     * The member's word, from the page or the lock screen. It ends the ring and goes to the station. [member]: the sign-in that
     * the button was made for. The `at` it is known by here, null = that sign-in is over and nothing happened.
     */
    @Synchronized fun answer(context: Context, id: String, answer: String, member: String = CrewStore.device(context)): String? {
        if (!CrewStore.active(context) || member != CrewStore.device(context)) return null
        val press = CrewStore.press(context, answer)
        val alarm = CrewStore.alarm(context, id)?.copy(answer = answer, refused = false)
        alarm?.let { CrewStore.keep(context, it) }
        CrewStore.say(context, "answer:$id", press)
        val rings = CrewStore.ringing(context)?.takeIf { it.id == id }
        if (rings != null) quiet(context, rings.token) else alarm?.let { show(context, it) }
        CrewScreen.renew()
        CrewPhone.answered(id, answer, false)
        return press.getString("at")
    }

    /** What the station holds now: [answer], or it [refused] it for good and the alarm is open again. Both are shown. */
    @Synchronized fun settled(context: Context, id: String, answer: String, refused: Boolean) {
        val alarm = CrewStore.alarm(context, id)?.takeIf { it.answer != answer || it.refused != refused }?.copy(answer = answer, refused = refused) ?: return
        CrewStore.keep(context, alarm)
        if (CrewStore.ringing(context)?.id != id) show(context, alarm)
        CrewScreen.renew()
    }

    /** Alarms, notices and what they left. Whether it is gone. */
    fun clear(context: Context): Boolean {
        val shown = NotificationManagerCompat.from(context)
        // Android lists a notice of this moment only later: `hide` would miss it
        end(context, null, false)
        hide(context)
        if (Build.VERSION.SDK_INT >= 26) shown.notificationChannels.filter { it.id.startsWith("crew-") }.forEach { drop(context, it.id) }
        return true
    }

    /** Every notice of an alarm or a message goes. */
    private fun hide(context: Context) = context.getSystemService(NotificationManager::class.java)
        .run { activeNotifications.filter { it.tag != null && it.id in listOf(OPEN_ID, MESSAGE_ID) }.forEach { cancel(it.tag, it.id) } }

    // --- notices

    /** ⚠️ It stands on the locked screen: what and where, never the further text of the alarm. */
    private fun note(context: Context, channel: String, alarm: CrewAlarm) = NotificationCompat.Builder(context, channel)
        .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, R.color.kp_red))
        .setContentTitle(alarm.title).setContentText(alarm.address)
        .setWhen(alarm.receivedAt).setShowWhen(true).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        // one notice each: folded together, their answers are taps away
        .setGroup("crew-${alarm.id}").setContentIntent(open(context, alarm.id))
    /** None for the general alarm: the phone does not know which one it is. */
    private fun NotificationCompat.Builder.answers(context: Context, alarm: CrewAlarm) = apply {
        if (alarm.id.isEmpty()) return@apply
        addAction(0, context.getString(R.string.crew_coming), act(context, CrewStore.COMING, alarm.id))
        addAction(0, context.getString(R.string.crew_not_coming), act(context, CrewStore.NOT_COMING, alarm.id))
    }

    fun ringNote(context: Context, ring: CrewRinging, again: Boolean = false): Notification {
        channels(context)
        val alarm = shown(context, ring)
        val screen = PendingIntent.getActivity(context, 0, Intent(context, CrewScreen::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION), FIXED)
        return note(context, if (ring.loud) ringChannel(context) else SCREEN, alarm).answers(context, alarm)
            .addAction(0, context.getString(R.string.watch_quiet), quietIntent(context, ring))
            .setSubText(if (alarm.kind == "test") context.getString(R.string.crew_test) else null)
            .setCategory(NotificationCompat.CATEGORY_ALARM).setPriority(NotificationCompat.PRIORITY_MAX)
            .setFullScreenIntent(screen, true).setOngoing(true).setOnlyAlertOnce(again)
            // Android ends the notice that rings alone, also when it holds the timer back; it leaves a service's notice alone
            .setTimeoutAfter((ring.until - 5_000 - SystemClock.elapsedRealtime()).coerceAtLeast(1))
            .apply { if (ring.loud) setSound(soundUri(context), AudioManager.STREAM_ALARM).setVibrate(BUZZ) }
            // Android 12 holds a service's notice back for 10 s
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build().apply { if (ring.loud) flags = flags or Notification.FLAG_INSISTENT }
    }

    /** The alarm without its ring. [aloud]: with the phone's usual tone. */
    @SuppressLint("MissingPermission") private fun show(context: Context, alarm: CrewAlarm, aloud: Boolean = false) {
        if (!TruppWatch.mayShow(context) || CrewStore.muted(context)) return
        channels(context)
        val note = note(context, NOTICES, alarm).setAutoCancel(true).setSilent(!aloud).setCategory(NotificationCompat.CATEGORY_EVENT)
        if (alarm.kind == "standdown") note.setSubText(context.getString(R.string.crew_standdown))
        else note.answers(context, alarm).setSubText(context.getString(if (alarm.refused) R.string.crew_refused else when (alarm.answer) {
            CrewStore.COMING -> R.string.crew_you_come
            CrewStore.NOT_COMING -> R.string.crew_you_do_not
            else -> R.string.crew_open
        }).takeIf { alarm.id.isNotEmpty() })
        NotificationManagerCompat.from(context).notify(alarm.id, OPEN_ID, note.build())
    }

    @SuppressLint("MissingPermission") private fun message(context: Context, push: CrewPush) {
        if (!TruppWatch.mayShow(context)) return
        channels(context)
        val text = push.content?.optString("text").orEmpty()
        NotificationManagerCompat.from(context).notify(push.id, MESSAGE_ID, NotificationCompat.Builder(context, NOTICES)
            .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, R.color.kp_red))
            .setContentTitle(push.content?.optString("title").orEmpty().ifBlank { context.getString(R.string.crew_message) })
            .setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE).setContentIntent(open(context, MESSAGE)).setAutoCancel(true).build())
    }

    /** The data makes one intent per alarm. */
    private fun open(context: Context, id: String) = PendingIntent.getActivity(context, 0, openIntent(context, id), FIXED)
    fun openIntent(context: Context, id: String): Intent {
        val app = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW).setData(Uri.fromParts("crew", id, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        // the general alarm: the app opens and says itself what is there
        return if (id.isEmpty()) app else OwnTap.sign(context, app.putExtra(OPEN, id))
    }
    /** ⚠️ The sign-in is part of the address: extras do not tell two of these apart, and an old button would answer for the next member. */
    private fun act(context: Context, what: String, id: String) = PendingIntent.getBroadcast(context, 0, Intent(context, CrewReceiver::class.java)
        .setAction(what).setData(Uri.fromParts("crew", id, CrewStore.device(context))), FIXED)
    private fun quietIntent(context: Context, ring: CrewRinging) = PendingIntent.getBroadcast(context, 0,
        Intent(context, CrewReceiver::class.java).setAction(QUIET).setData(Uri.fromParts("ring", ring.token, null)).putExtra(TOKEN, ring.token), FIXED)
    const val QUIET = "quiet"

    // --- channels

    /** Android never changes the sound of a channel. So each sound has its own, and only the chosen one exists. */
    fun ringChannel(context: Context) = RINGS + CrewStore.sound(context)
    private fun soundUri(context: Context) = Uri.parse("android.resource://${context.packageName}/raw/crew_${CrewStore.sound(context)}")

    /** Refused while the ring still uses it; the next `channels` does it then. */
    private fun drop(context: Context, id: String) = runCatching { NotificationManagerCompat.from(context).deleteNotificationChannel(id) }

    fun channels(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val manager = context.getSystemService(NotificationManager::class.java)
        val ring = ringChannel(context)
        manager.notificationChannels.filter { it.id.startsWith(RINGS) && it.id != ring }.forEach { drop(context, it.id) }
        manager.createNotificationChannel(NotificationChannel(ring, context.getString(R.string.crew_channel), NotificationManager.IMPORTANCE_HIGH).apply {
            description = context.getString(R.string.crew_channel_text)
            setSound(soundUri(context), TruppWatch.LOUD)
            enableVibration(true)
            vibrationPattern = BUZZ
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            // counts only once the member allowed the app to pass «Bitte nicht stören»
            setBypassDnd(true)
        })
        manager.createNotificationChannel(NotificationChannel(SCREEN, context.getString(R.string.crew_channel_screen), NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(null, null)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setBypassDnd(true)
        })
        manager.createNotificationChannel(NotificationChannel(NOTICES, context.getString(R.string.crew_notices), NotificationManager.IMPORTANCE_DEFAULT).apply {
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
    }
}

/** The buttons of the notices, the end of a ring, and a phone that restarted. */
class CrewReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!CrewStore.active(context)) return
        when (intent.action) {
            CrewStore.COMING, CrewStore.NOT_COMING -> {
                CrewAlarms.answer(context, intent.data?.schemeSpecificPart ?: return, intent.action!!, intent.data?.fragment.orEmpty()) ?: return
                // Android lets the app live until this is done
                val hold = goAsync()
                CrewSync.now(context) { hold?.finish() }
            }
            CrewAlarms.QUIET -> intent.getStringExtra(CrewAlarms.TOKEN)?.let { CrewAlarms.quiet(context, it) }
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> {
                // A ring ended with the old app or before the restart. The first unlock comes here too, and may find one that goes on.
                if (intent.action != Intent.ACTION_BOOT_COMPLETED || CrewStore.ringing(context) == null) CrewAlarms.quiet(context)
                CrewAreas.arm(context)
                CrewSync.later(context)
            }
        }
    }
}

/**
 * Lives for the minute of the ring: keeps the phone awake, plays the sound and vibrates. ⚠️ Its type is
 * «systemExempted», which Android gives to an app with exact alarms: the «shortService» type stays silent from
 * Android 17 on, without an error.
 */
class CrewRing : Service() {
    private val main = Handler(Looper.getMainLooper())
    private val audio by lazy { getSystemService(AudioManager::class.java) }
    private var ring: CrewRinging? = null
    private var start = 0
    private var own: MediaPlayer? = null
    private var awake: PowerManager.WakeLock? = null
    private var since = 0L
    private var heard = false
    /** its own sound does not work: the notice has it */
    private var handed = false

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val now = CrewStore.ringing(this)
        // Android ends an app whose service shows no notice at all, also when that ring is over by now
        val shows = runCatching { foreground(now ?: CrewRinging("", "", 0, System.currentTimeMillis(), 0, 0)) }.isSuccess
        if (now == null || now.token != intent?.getStringExtra(CrewAlarms.TOKEN)) {
            // a newer start keeps the service
            stopSelf(startId)
            return START_NOT_STICKY
        }
        // the notice rings alone, and Android does not let the app live
        if (!shows) {
            CrewAlarms.aloud(this, now)
            stopSelf(startId)
            return START_NOT_STICKY
        }
        current = this
        hush()
        ring = now
        start = startId
        since = SystemClock.elapsedRealtime()
        heard = false
        handed = false
        if (awake == null) awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kp:crew").apply { setReferenceCounted(false) }
        awake?.acquire(CrewAlarms.RING_MS + 5_000)
        main.removeCallbacksAndMessages(null)
        look()
        return START_NOT_STICKY
    }

    private fun foreground(ring: CrewRinging) = ServiceCompat.startForeground(this, RING_ID, CrewAlarms.ringNote(this, ring),
        if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED else 0)

    /** Its sound plays, all the time: a phone call or another setting can end it, and it comes back. */
    private fun look() {
        val ring = ring ?: return
        if (SystemClock.elapsedRealtime() - since >= CrewAlarms.RING_MS) return CrewAlarms.quiet(this, ring.token)
        // not into somebody's ear during a phone call: the phone vibrates then
        val call = audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION
        // «Bitte nicht stören» without alarms: only the notice's channel may pass
        val mute = audio.isStreamMute(AudioManager.STREAM_ALARM)
        if (call || mute || handed) hush()
        else if (own == null) own = runCatching { CrewSounds.player(this, CrewStore.sound(this))?.apply { isLooping = true; start() } }.getOrNull()
        buzz()
        val plays = runCatching { own?.isPlaying }.getOrNull() == true
        if (plays && !heard) { heard = true; CrewAlarms.sounded(this, ring) }
        if (!plays && !call && !handed && SystemClock.elapsedRealtime() - since >= HEAR_MS) hand(ring)
        main.postDelayed(::look, STEP_MS)
    }
    private fun hand(ring: CrewRinging) { handed = true; hush(); CrewAlarms.aloud(this, ring) }
    private fun hush() { own?.release(); own = null }

    private var buzzes = false
    private fun buzz() {
        if (buzzes) return
        buzzes = true
        @Suppress("DEPRECATION") val motor = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        @Suppress("DEPRECATION") if (Build.VERSION.SDK_INT >= 26) motor.vibrate(VibrationEffect.createWaveform(BUZZ, 0), TruppWatch.LOUD) else motor.vibrate(BUZZ, 0, TruppWatch.LOUD)
    }

    /** Ends when its own ring did; the next one has its own start. */
    private fun over(token: String) {
        if (ring?.token != token) return
        ring = null
        main.removeCallbacksAndMessages(null)
        hush()
        stopSelf(start)
    }

    override fun onDestroy() {
        ring = null
        main.removeCallbacksAndMessages(null)
        hush()
        @Suppress("DEPRECATION") if (buzzes) (getSystemService(Context.VIBRATOR_SERVICE) as Vibrator).cancel()
        awake?.release()
        if (current === this) current = null
    }
    override fun onBind(intent: Intent?) = null

    companion object {
        private const val RING_ID = 81
        private const val HEAR_MS = 1_000L
        private const val STEP_MS = 250L
        private val BUZZ = longArrayOf(0, 800, 400)
        @Volatile private var current: CrewRing? = null

        /** From Android 14 on the type needs «Wecker und Erinnerungen». */
        fun may(context: Context) = Build.VERSION.SDK_INT < 34 || TruppWatch.mayRing(context)
        fun end(token: String) { current?.run { if (Looper.myLooper() == main.looper) over(token) else main.post { over(token) } } }

        /** A clock that somebody turned down must not turn down the fire alarm. Afterwards it is as before. */
        fun raise(context: Context) {
            val audio = context.getSystemService(AudioManager::class.java)
            val least = audio.getStreamMaxVolume(AudioManager.STREAM_ALARM) * 7 / 10
            val now = audio.getStreamVolume(AudioManager.STREAM_ALARM)
            if (now >= least) return
            if (CrewStore.volume(context) == null) CrewStore.volume(context, now)
            runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, least, 0) }
        }
        /** The volume from before the ring, also when Android ended the app that raised it. */
        fun volumeBack(context: Context) {
            val before = CrewStore.volume(context) ?: return
            if (runCatching { context.getSystemService(AudioManager::class.java).setStreamVolume(AudioManager.STREAM_ALARM, before, 0) }.isSuccess) CrewStore.volume(context, null)
        }
    }
}
