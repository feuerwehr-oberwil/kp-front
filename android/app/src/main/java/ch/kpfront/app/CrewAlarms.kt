// The alarm of the crew on this phone: it rings at the alarm volume, also on silent, locked and with the app
// closed, until somebody answers, takes «Ton aus» or a minute is over. Then it stays as a silent notice with
// the same two answers. Nothing here needs the page or the network.
//
// Two parts make the sound. The notice itself: Android plays its channel's sound again and again, also when it
// refuses the service below, and through «Bitte nicht stören» once the member allowed that. And `CrewRing`,
// which listens whether that sound is there (a Xiaomi on «Lautlos» only vibrates) and plays it if not.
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
    private const val RINGS = "crew-alarm-"
    /** extra of a tap: the alarm's id, or `MESSAGE` */
    const val OPEN = "ch.kpfront.app.crew"
    const val MESSAGE = "message"
    private const val FIXED = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    private val BUZZ = longArrayOf(0, 800, 400, 800, 400, 800, 1200)

    /** A push. False = not for the crew. */
    @Synchronized fun receive(context: Context, data: Map<String, String>, now: Long = System.currentTimeMillis()): Boolean {
        val push = CrewPush.read(data, CrewStore.key(context)) ?: return false
        // signed out, or this station is left: the sender does not know it yet
        if (!CrewStore.active(context)) return true
        val known = CrewStore.alarm(context, push.id)
        val move = push.move(known, now)
        when {
            move == CrewPush.Move.NOTHING -> return true
            move == CrewPush.Move.MESSAGE -> { if (!CrewStore.muted(context)) message(context, push); return true }
            // the sender does not know yet that this phone is switched off: it only stands in the app
            CrewStore.muted(context) -> {
                val alarm = push.alarm(context, known, now)
                CrewStore.keep(context, alarm)
                CrewSync.receipt(context, alarm, now, false)
            }
            move == CrewPush.Move.RING -> ring(context, push.alarm(context, known, now).copy(rangAt = now))
            move == CrewPush.Move.SHOW -> {
                val alarm = push.alarm(context, known, now)
                CrewStore.keep(context, alarm)
                // an update of the alarm that rings changes its words, not its sound
                if (CrewStore.ringing(context) == alarm.id) { CrewScreen.renew(); post(context, alarm, again = true) } else show(context, alarm)
                CrewSync.receipt(context, alarm, now, false)
            }
            move == CrewPush.Move.STAND_DOWN -> {
                val alarm = push.alarm(context, known, now)
                CrewStore.keep(context, alarm)
                if (CrewStore.ringing(context) == alarm.id) quiet(context)
                show(context, alarm, aloud = true)
                CrewSync.receipt(context, alarm, now, false)
            }
        }
        CrewPhone.tell("alarm", push.id)
        return true
    }

    /** The member's switch for this phone. Off = no ring and no notice; what arrives stands in the app. */
    @Synchronized fun mute(context: Context, muted: Boolean) {
        CrewStore.muted(context, muted)
        if (!muted) return
        if (CrewStore.ringing(context) != null) quiet(context)
        hide(context)
    }

    private fun ring(context: Context, alarm: CrewAlarm) {
        CrewStore.keep(context, alarm)
        // the one that rang until now stays as a notice
        CrewStore.ringing(context)?.takeIf { it != alarm.id }?.let { CrewStore.alarm(context, it) }?.let { show(context, it) }
        CrewStore.ringing(context, alarm.id)
        // still open from the alarm before: Android does not start it again, and its buttons must answer this one
        CrewScreen.renew()
        channels(context)
        // ends the ring also when Android ends this app meanwhile
        val alarms = context.getSystemService(AlarmManager::class.java)
        val end = System.currentTimeMillis() + RING_MS + 2_000
        if (TruppWatch.mayRing(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, end, endIntent(context))
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, end, endIntent(context))
        val served = CrewRing.may(context) && runCatching {
            ContextCompat.startForegroundService(context, Intent(context, CrewRing::class.java).putExtra(OPEN, alarm.id))
        }.isSuccess
        if (!served && !TruppWatch.mayShow(context)) {
            // nobody heard or saw it: an update may still ring once the member allowed it
            CrewStore.keep(context, alarm.copy(rangAt = null))
            quiet(context)
            CrewSync.receipt(context, alarm, alarm.receivedAt, false)
        } else if (!served) { post(context, alarm); CrewSync.receipt(context, alarm, alarm.receivedAt, CrewChecks.notifications(context) && CrewChecks.loud(context)) }
    }

    /** The ringing notice without the service. [again]: new words for the one that rings, whose sound goes on. */
    @SuppressLint("MissingPermission") fun post(context: Context, alarm: CrewAlarm, again: Boolean = false) {
        if (TruppWatch.mayShow(context)) NotificationManagerCompat.from(context).notify(RING_ID, ringNote(context, alarm, again))
    }

    /** No sound any more; the alarm that rang stays as a silent notice. */
    @Synchronized fun quiet(context: Context) {
        val alarm = CrewStore.ringing(context)?.let { CrewStore.alarm(context, it) }
        CrewStore.ringing(context, null)
        context.getSystemService(AlarmManager::class.java).cancel(endIntent(context))
        if (alarm != null) show(context, alarm)
        CrewRing.end()
        CrewRing.volumeBack(context)
        NotificationManagerCompat.from(context).cancel(RING_ID)
        CrewScreen.renew()
    }

    /** The member's word, from the page or the lock screen. It ends the ring and goes to the station. */
    @Synchronized fun answer(context: Context, id: String, answer: String, at: String) {
        val alarm = CrewStore.alarm(context, id)?.copy(answer = answer)
        alarm?.let { CrewStore.keep(context, it) }
        CrewStore.say(context, "answer:$id", JSONObject().put("answer", answer).put("at", at))
        if (CrewStore.ringing(context) == id) quiet(context) else alarm?.let { show(context, it) }
        CrewScreen.renew()
        CrewPhone.answered(id, answer, false)
    }

    /** Alarms, notices and what they left. Whether it is gone. */
    fun clear(context: Context): Boolean {
        val shown = NotificationManagerCompat.from(context)
        CrewStore.ringing(context)?.let { quiet(context) }
        hide(context)
        if (Build.VERSION.SDK_INT >= 26) shown.notificationChannels.filter { it.id.startsWith("crew-") }.forEach { drop(context, it.id) }
        return true
    }

    /** Every notice of an alarm or a message goes. */
    private fun hide(context: Context) = context.getSystemService(NotificationManager::class.java)
        .run { activeNotifications.filter { it.tag != null && it.id in listOf(OPEN_ID, MESSAGE_ID) }.forEach { cancel(it.tag, it.id) } }

    // --- notices

    private fun note(context: Context, channel: String, alarm: CrewAlarm): NotificationCompat.Builder {
        val open = open(context, alarm.id)
        val place = listOf(alarm.address, alarm.text).filter { it.isNotBlank() }.joinToString("\n")
        return NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_kp).setColor(ContextCompat.getColor(context, R.color.kp_red))
            .setContentTitle(alarm.title).setContentText(alarm.address.ifBlank { alarm.text })
            .setStyle(NotificationCompat.BigTextStyle().bigText(place))
            .setWhen(alarm.receivedAt).setShowWhen(true).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            // one notice each: folded together, their answers are taps away
            .setGroup("crew-${alarm.id}").setContentIntent(open)
    }
    private fun NotificationCompat.Builder.answers(context: Context, alarm: CrewAlarm) = apply {
        addAction(0, context.getString(R.string.crew_coming), act(context, CrewStore.COMING, alarm.id))
        addAction(0, context.getString(R.string.crew_not_coming), act(context, CrewStore.NOT_COMING, alarm.id))
    }

    fun ringNote(context: Context, alarm: CrewAlarm, again: Boolean = false): Notification {
        channels(context)
        val screen = PendingIntent.getActivity(context, 0, Intent(context, CrewScreen::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION), FIXED)
        return note(context, ringChannel(context), alarm).answers(context, alarm)
            .addAction(0, context.getString(R.string.watch_quiet), act(context, QUIET, alarm.id))
            .setSubText(if (alarm.kind == "test") context.getString(R.string.crew_test) else null)
            .setCategory(NotificationCompat.CATEGORY_ALARM).setPriority(NotificationCompat.PRIORITY_MAX)
            .setSound(soundUri(context), AudioManager.STREAM_ALARM).setVibrate(BUZZ)
            .setFullScreenIntent(screen, true).setOngoing(true).setOnlyAlertOnce(again)
            // Android 12 holds a service's notice back for 10 s
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build().apply { flags = flags or Notification.FLAG_INSISTENT }
    }

    /** The alarm without its ring. [aloud]: with the phone's usual tone. */
    @SuppressLint("MissingPermission") private fun show(context: Context, alarm: CrewAlarm, aloud: Boolean = false) {
        if (!TruppWatch.mayShow(context) || CrewStore.muted(context)) return
        channels(context)
        val note = note(context, NOTICES, alarm).setAutoCancel(true).setSilent(!aloud).setCategory(NotificationCompat.CATEGORY_EVENT)
        if (alarm.kind == "standdown") note.setSubText(context.getString(R.string.crew_standdown))
        else note.answers(context, alarm).setSubText(context.getString(when (alarm.answer) {
            CrewStore.COMING -> R.string.crew_you_come
            CrewStore.NOT_COMING -> R.string.crew_you_do_not
            else -> R.string.crew_open
        }))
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
    fun openIntent(context: Context, id: String) = OwnTap.sign(context, Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW)
        .setData(Uri.fromParts("crew", id, null)).putExtra(OPEN, id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    private fun act(context: Context, what: String, id: String) = PendingIntent.getBroadcast(context, 0,
        Intent(context, CrewReceiver::class.java).setAction(what).setData(Uri.fromParts("crew", id, null)).putExtra(OPEN, id), FIXED)
    private fun endIntent(context: Context) = PendingIntent.getBroadcast(context, 0, Intent(context, CrewReceiver::class.java).setAction(QUIET), FIXED)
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
        manager.createNotificationChannel(NotificationChannel(NOTICES, context.getString(R.string.crew_notices), NotificationManager.IMPORTANCE_DEFAULT).apply {
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
    }
}

/** The buttons of the notices, the end of a ring, and a phone that restarted. */
class CrewReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!CrewStore.active(context)) return
        val id = intent.getStringExtra(CrewAlarms.OPEN)
        when (intent.action) {
            CrewStore.COMING, CrewStore.NOT_COMING -> if (id != null) {
                CrewAlarms.answer(context, id, intent.action!!, CrewStore.iso(System.currentTimeMillis()))
                // Android lets the app live until this is done
                val hold = goAsync()
                CrewSync.now(context) { hold?.finish() }
            }
            CrewAlarms.QUIET -> if (id == null || id == CrewStore.ringing(context)) CrewAlarms.quiet(context)
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> {
                // the ring ended with the phone
                if (CrewStore.ringing(context) != null) CrewAlarms.quiet(context)
                CrewAreas.arm(context)
                CrewSync.later(context)
            }
        }
    }
}

/**
 * Lives for the minute of the ring: keeps the phone awake, listens whether the notice is heard and plays the
 * sound itself if not. ⚠️ Its type is «systemExempted», which Android gives to an app with exact alarms: the
 * «shortService» type stays silent from Android 17 on, without an error.
 */
class CrewRing : Service() {
    private val main = Handler(Looper.getMainLooper())
    private val audio by lazy { getSystemService(AudioManager::class.java) }
    private var alarm: CrewAlarm? = null
    private var own: MediaPlayer? = null
    private var awake: PowerManager.WakeLock? = null
    private var since = 0L
    private var heard = false

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val now = intent?.getStringExtra(CrewAlarms.OPEN)?.let { CrewStore.alarm(this, it) }
        if (now == null || CrewStore.ringing(this) != now.id) {
            // answered before the service came up. Android ends an app whose service shows no notice at all.
            runCatching { foreground(now ?: CrewAlarm("", 0, "alarm", getString(R.string.crew_alarm), receivedAt = System.currentTimeMillis())) }
            stopSelf(startId)
            return START_NOT_STICKY
        }
        current = this
        report()
        alarm = now
        since = SystemClock.elapsedRealtime()
        heard = false
        // refused after all: the notice rings alone
        runCatching { foreground(now) }.onFailure { CrewAlarms.post(this, now) }
        if (awake == null) awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kp:crew").apply { setReferenceCounted(false) }
        awake?.acquire(CrewAlarms.RING_MS + 5_000)
        raise()
        main.removeCallbacksAndMessages(null)
        main.postDelayed(::look, HEAR_MS)
        return START_NOT_STICKY
    }

    private fun foreground(alarm: CrewAlarm) = ServiceCompat.startForeground(this, RING_ID, CrewAlarms.ringNote(this, alarm),
        if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED else 0)

    /** Somebody hears it, all the time: opening the notices ends Android's own sound, and a phone call this one. */
    private fun look() {
        if (SystemClock.elapsedRealtime() - since >= CrewAlarms.RING_MS) return CrewAlarms.quiet(this)
        val call = audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION
        // Android 7 cannot be asked: there the notice's sound has to do
        val others = if (Build.VERSION.SDK_INT < 26) 1 else AlarmSound.sounding(this) - if (own?.isPlaying == true) 1 else 0
        // not into somebody's ear during a phone call: the phone vibrates then
        val mine = others <= 0 && !call
        if (mine && own == null) own = CrewSounds.player(this, CrewStore.sound(this))?.apply { isLooping = true; start() }
        else if (!mine) hush()
        if (others <= 0) buzz()
        if (!heard && (others > 0 || own != null)) { heard = true; report() }
        main.postDelayed(::look, STEP_MS)
    }
    private fun hush() { own?.release(); own = null }

    private var buzzes = false
    private fun buzz() {
        if (buzzes) return
        buzzes = true
        @Suppress("DEPRECATION") val motor = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        @Suppress("DEPRECATION") if (Build.VERSION.SDK_INT >= 26) motor.vibrate(VibrationEffect.createWaveform(BUZZ, 0), TruppWatch.LOUD) else motor.vibrate(BUZZ, 0, TruppWatch.LOUD)
    }

    /** A clock that somebody turned down must not turn down the fire alarm. Afterwards it is as before. */
    private fun raise() {
        val least = audio.getStreamMaxVolume(AudioManager.STREAM_ALARM) * 7 / 10
        val now = audio.getStreamVolume(AudioManager.STREAM_ALARM)
        if (now >= least) return
        if (CrewStore.volume(this) == null) CrewStore.volume(this, now)
        runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, least, 0) }
    }

    /** Once per ring: the station hears whether this phone made its tone. */
    private fun report() {
        alarm?.let { CrewSync.receipt(this, it, it.receivedAt, heard) }
        if (heard) alarm = null
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        report()
        hush()
        @Suppress("DEPRECATION") if (buzzes) (getSystemService(Context.VIBRATOR_SERVICE) as Vibrator).cancel()
        // another ring may have started meanwhile, and keeps it
        if (CrewStore.ringing(this) == null) volumeBack(this)
        awake?.release()
        if (current === this) current = null
    }
    override fun onBind(intent: Intent?) = null

    companion object {
        private const val RING_ID = 81
        private const val HEAR_MS = 1_000L
        private const val STEP_MS = 250L
        private val BUZZ = longArrayOf(0, 800, 400)
        private var current: CrewRing? = null

        /** From Android 14 on the type needs «Wecker und Erinnerungen». */
        fun may(context: Context) = Build.VERSION.SDK_INT < 34 || TruppWatch.mayRing(context)
        fun end() { current?.stopSelf() }
        /** The volume from before the ring, also when Android ended the app that raised it. */
        fun volumeBack(context: Context) {
            val before = CrewStore.volume(context) ?: return
            if (runCatching { context.getSystemService(AudioManager::class.java).setStreamVolume(AudioManager.STREAM_ALARM, before, 0) }.isSuccess) CrewStore.volume(context, null)
        }
    }
}
