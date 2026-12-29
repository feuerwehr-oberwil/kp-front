// The page's way to the crew's part of this phone (src/lib/native/crewPhone.ts has the interface and what each
// call means). The work is in CrewAlarms (rings), CrewSync (the station) and CrewAreas («Im Dorf»); all of
// them run without the page. A phone without a signed-in member holds no key, and then nothing of it runs and no
// permission is asked.
package ch.kpfront.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject

/** ⚠️ Each is only true when it holds now: a phone that would stay silent must say so. */
object CrewChecks {
    /** The alarm may be shown, also over the lock screen. */
    fun notifications(context: Context) = TruppWatch.mayShow(context) && off(context) == null && overLock(context)
    /** The channel of the alarm that the member switched off, null = none. */
    fun off(context: Context) = CrewAlarms.channels(context).let {
        listOf(CrewAlarms.ringChannel(context), CrewAlarms.SCREEN).firstOrNull { NotificationManagerCompat.from(context).getNotificationChannelCompat(it)?.importance == NotificationManagerCompat.IMPORTANCE_NONE }
    }
    fun overLock(context: Context) = Build.VERSION.SDK_INT < 34 || context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()

    /** It would be heard on silent and in «Bitte nicht stören». */
    fun loud(context: Context) = channelLoud(context) && TruppWatch.mayRing(context) && passes(context) && !silenced(context)
    fun channelLoud(context: Context) = channel(context)?.let { it.importance >= NotificationManagerCompat.IMPORTANCE_HIGH && it.sound != null } != false
    /** «Bitte nicht stören» lets it through, whatever the member sets there later. */
    fun passes(context: Context) = context.getSystemService(NotificationManager::class.java).isNotificationPolicyAccessGranted
    /** «Lautlos» in the sense of total silence: nothing passes that. */
    fun silenced(context: Context) = context.getSystemService(NotificationManager::class.java).currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_NONE

    /** The channel makes its sound now. In doubt not: an update may ring then. */
    fun sounds(context: Context) = TruppWatch.mayShow(context) && channelLoud(context) && when (context.getSystemService(NotificationManager::class.java).currentInterruptionFilter) {
        NotificationManager.INTERRUPTION_FILTER_NONE -> false
        NotificationManager.INTERRUPTION_FILTER_PRIORITY -> channel(context)?.canBypassDnd() == true
        else -> true
    }

    /** Android does not hold the app back. */
    fun battery(context: Context) = context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

    /** The areas are watched with the app closed. */
    fun location(context: Context) = place(context) && background(context) && locationOn(context) && CrewStore.fenced(context)
    fun place(context: Context) = granted(context, Manifest.permission.ACCESS_FINE_LOCATION)
    fun background(context: Context) = Build.VERSION.SDK_INT < 29 || granted(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
    fun locationOn(context: Context) = LocationManagerCompat.isLocationEnabled(context.getSystemService(LocationManager::class.java))

    fun all(context: Context): JSONObject = JSONObject().put("notifications", notifications(context)).put("loud", loud(context))
        .put("battery", battery(context)).put("location", location(context))

    private fun granted(context: Context, permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    /** Null where Android has no channels. */
    private fun channel(context: Context) = CrewAlarms.channels(context).let { NotificationManagerCompat.from(context).getNotificationChannelCompat(CrewAlarms.ringChannel(context)) }
}

@CapacitorPlugin(name = "CrewPhone", permissions = [
    Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    Permission(alias = "place", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
    Permission(alias = "background", strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]),
])
class CrewPhone : Plugin() {
    private var trial: MediaPlayer? = null
    /** the page is on the screen: no sound is tried out behind it */
    private var open = false

    override fun load() { page = this }
    override fun handleOnDestroy() { hush(); if (page === this) page = null }
    override fun handleOnStart() { 
        synchronized(this) { open = true }
        // awake and in the app, where the alarm stands
        CrewStore.ringing(context)?.takeIf { it.id.isEmpty() }?.let { CrewAlarms.quiet(context, it.token) }
    }
    override fun handleOnStop() { synchronized(this) { open = false; hush() } }

    @PluginMethod fun state(call: PluginCall) {
        // a permission that was given or taken in the settings: the station's list shows whether this phone rings
        if (CrewStore.active(context) && CrewStore.confirmed(context) != null && CrewSync.outdated(context)) {
            CrewSync.register(context)
            CrewAreas.arm(context)
        }
        answerState(call)
    }
    private fun answerState(call: PluginCall) = call.resolve(JSObject()
        .put("deviceId", CrewStore.device(context)).put("registered", CrewSync.registered(context))
        // without a member no channel is made, so nothing is looked at
        .put("checks", if (CrewStore.active(context)) CrewChecks.all(context) else JSONObject().put("notifications", false).put("loud", false).put("battery", false).put("location", false))
        .put("sound", CrewStore.sound(context)).put("muted", CrewStore.muted(context))
        .put("area", JSObject().put("on", CrewStore.areas(context) != null).put("inside", CrewStore.inside(context) ?: JSONObject.NULL))
        .put("waiting", CrewStore.words(context).count { it.key.startsWith("answer:") }))

    /** After the sign-in and at each start. The first call makes the key: from then on the phone rings. */
    @PluginMethod fun register(call: PluginCall) {
        if (StationAddress.chosen(context) == null) return call.reject("No station")
        // without a session there is no member
        if (!CrewSync.signIn(context)) return call.reject("Not signed in")
        CrewAlarms.channels(context)
        CrewAreas.arm(context)
        CrewStore.say(context, "device:", JSONObject())
        CrewSync.now(context) { call.resolve() }
    }

    /** One step per call: the first thing that is missing. The page asks again while its check is still false. */
    @PluginMethod fun ask(call: PluginCall) {
        when (call.getString("what")) {
            "notifications" -> when {
                !TruppWatch.mayShow(context) -> dialog(call, "notifications", if (Build.VERSION.SDK_INT >= 33) "notifications" else null)
                !CrewChecks.overLock(context) && CrewChecks.off(context) == null -> page(call, "android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT")
                CrewChecks.off(context) != null -> channel(call, CrewChecks.off(context)!!)
                else -> answerState(call)
            }
            "loud" -> when {
                !CrewChecks.channelLoud(context) -> channel(call, CrewAlarms.ringChannel(context))
                !TruppWatch.mayRing(context) -> page(call, Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                // only newer phones open the app's own line; the others show the list
                !CrewChecks.passes(context) -> page(call, "android.settings.NOTIFICATION_POLICY_ACCESS_DETAIL_SETTINGS", Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
                CrewChecks.silenced(context) -> page(call, null, "android.settings.ZEN_MODE_SETTINGS")
                else -> answerState(call)
            }
            "battery" -> if (CrewChecks.battery(context)) answerState(call) else page(call, "android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            "location" -> when {
                !CrewChecks.place(context) -> dialog(call, "location", "place")
                // Android asks for this one only on its own, after the first
                !CrewChecks.background(context) -> dialog(call, "background", "background")
                !CrewChecks.locationOn(context) -> page(call, null, Settings.ACTION_LOCATION_SOURCE_SETTINGS)
                else -> answerState(call)
            }
            else -> call.reject("what is missing")
        }
    }
    /** Android's question, once; after a refusal the app's page in the settings. */
    private fun dialog(call: PluginCall, what: String, alias: String?) {
        val asked = CrewStore.asked(context, what)
        if (alias != null && getPermissionState(alias) != PermissionState.GRANTED && !(asked && getPermissionState(alias) == PermissionState.DENIED)) requestPermissionForAlias(alias, call, "answered")
        else page(call, Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
    }
    @PermissionCallback private fun answered(call: PluginCall) = settled(call)

    private fun channel(call: PluginCall, id: String) = open(call, listOf(Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).putExtra(Settings.EXTRA_CHANNEL_ID, id)))
    /** The app's own line of a settings page, or the page [list] where that is missing. */
    @SuppressLint("BatteryLife") private fun page(call: PluginCall, own: String?, list: String? = null) = open(call,
        listOfNotNull(own?.let { Intent(it, Uri.parse("package:${context.packageName}")) }, list?.let(::Intent),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))))
    private fun open(call: PluginCall, pages: List<Intent>) {
        for (page in pages) if (runCatching { startActivityForResult(call, page, "returned") }.isSuccess) return
        answerState(call)
    }
    @ActivityCallback private fun returned(call: PluginCall?, @Suppress("UNUSED_PARAMETER") result: ActivityResult) { call?.let(::settled) }

    private fun settled(call: PluginCall) {
        CrewAreas.arm(context)
        if (CrewStore.active(context) && CrewSync.outdated(context)) CrewSync.register(context)
        answerState(call)
    }

    @PluginMethod fun alarms(call: PluginCall) = call.resolve(JSObject().put("alarms", JSArray(CrewStore.alarms(context).map {
        JSObject().put("id", it.id).put("rev", it.rev).put("kind", it.kind).put("title", it.title).put("address", it.address).put("text", it.text)
            .put("group", it.group).put("lat", it.lat ?: JSONObject.NULL).put("lng", it.lng ?: JSONObject.NULL)
            .put("received_at", CrewStore.iso(it.receivedAt)).put("rang", it.rangAt != null).put("answer", it.answer)
    })))

    @PluginMethod fun answer(call: PluginCall) {
        val id = call.getString("alarmId")
        val answer = call.getString("answer")
        val at = call.getString("at")
        if (id.isNullOrEmpty() || at.isNullOrEmpty() || answer != CrewStore.COMING && answer != CrewStore.NOT_COMING) return call.reject("Not an answer")
        CrewAlarms.answer(context, id, answer!!, at)
        CrewSync.now(context) { 
            val outcome = CrewSync.outcome(id, at)
            call.resolve(JSObject().put("sent", outcome == true).put("refused", outcome == false))
        }
    }

    @PluginMethod fun sounds(call: PluginCall) = call.resolve(JSObject().put("sounds", JSArray(CrewSounds.names.map { (id, name) -> JSObject().put("id", id).put("name", context.getString(name)) })))
    @PluginMethod fun playSound(call: PluginCall) {
        val id = call.getString("id").takeIf { it in CrewSounds.files } ?: return call.reject("No such sound")
        synchronized(this) {
            hush()
            if (open) trial = CrewSounds.player(context, id)?.apply { setOnCompletionListener { hush() }; start() }
        }
        call.resolve()
    }
    @PluginMethod fun stopSound(call: PluginCall) { hush(); call.resolve() }
    @PluginMethod fun chooseSound(call: PluginCall) {
        val id = call.getString("id").takeIf { it in CrewSounds.files } ?: return call.reject("No such sound")
        CrewStore.sound(context, id)
        if (CrewStore.active(context)) CrewAlarms.channels(context)
        call.resolve()
    }
    @Synchronized private fun hush() { trial?.release(); trial = null }

    /** The member's switch for the alarms and messages of this phone. A sign-out forgets it. */
    @PluginMethod fun setMuted(call: PluginCall) {
        val muted = call.getBoolean("muted") ?: return call.reject("muted is missing")
        if (!CrewStore.active(context)) return call.reject("No member")
        CrewAlarms.mute(context, muted)
        CrewSync.register(context)
        answerState(call)
    }

    @PluginMethod fun setAreas(call: PluginCall) {
        val shape = call.getObject("areas")
        val coordinates = shape?.optJSONArray("coordinates")?.toString()
        if (shape != null && (shape.optString("type") != "MultiPolygon" || coordinates == null || CrewArea.read(coordinates) == null)) return call.reject("Not an area")
        CrewAreas.set(context, coordinates)
        call.resolve()
    }

    @PluginMethod fun stop(call: PluginCall) { hush(); if (clear(context)) call.resolve() else call.reject("Not all of it is gone") }

    /** A tap on a notice, also when it started the app: kept until the page listens. */
    override fun handleOnNewIntent(intent: Intent) {
        val id = OwnTap.take(context, intent, CrewAlarms.OPEN) ?: return
        if (id == CrewAlarms.MESSAGE) notifyListeners("message", JSObject(), true)
        else {
            // awake and in the app
            CrewStore.ringing(context)?.takeIf { it.id == id }?.let { CrewAlarms.quiet(context, it.token) }
            notifyListeners("alarm", JSObject().put("id", id), true)
        }
    }

    companion object {
        /** the page, while the app lives */
        @SuppressLint("StaticFieldLeak") private var page: CrewPhone? = null

        fun tell(event: String, id: String? = null) { page?.notifyListeners(event, JSObject().apply { if (id != null) put("id", id) }) }
        /** [refused]: the station does not take it, and nobody tries again. */
        fun answered(id: String, answer: String, sent: Boolean, refused: Boolean = false) { page?.notifyListeners("answer", JSObject().put("alarmId", id).put("answer", answer).put("sent", sent).put("refused", refused)) }

        /** The member is out: key, alarms, queue, areas and fences go. Whether all of it is gone. */
        fun clear(context: Context): Boolean = synchronized(CrewAlarms) {
            // not between two steps of a push that arrives now
            CrewAreas.clear(context)
            CrewAlarms.clear(context)
            WhenOnline.CREW.cancel(context)
            CrewStore.clear(context)
        }
    }
}
