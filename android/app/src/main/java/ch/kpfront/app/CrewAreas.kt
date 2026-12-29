// «Im Dorf»: whether the member is in one of their areas, also with the app closed. The areas are polygons
// and stay on this phone; the station hears only «in» or «out», when that changes.
//
// Android's fences are circles. So a circle around each area wakes the app, and a second one around the place it
// was last seen, as wide as the way to the nearest border: nobody crosses a border without leaving it. Then the
// app looks at the polygons itself. A job looks every three hours too, because Android drops all fences
// when the location is switched off and tells nobody when it is on again.
// ⚠️ No place is kept, sent or logged.
package ch.kpfront.app

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.location.Location
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import org.json.JSONArray
import org.json.JSONObject

/** A circle of the phone. */
data class Fence(val id: String, val lat: Double, val lng: Double, val radius: Double)

/** The coordinates of a GeoJSON MultiPolygon: areas, their rings (the first is the outline, others are holes), points `[lng, lat]`. */
class CrewArea(private val areas: List<List<List<DoubleArray>>>) {
    /** Metres to the nearest border: positive inside one of the areas, negative outside all of them. */
    fun depth(lat: Double, lng: Double): Double {
        val depths = areas.map { rings ->
            var inside = false
            var near = Double.MAX_VALUE
            for (ring in rings) for (i in ring.indices) {
                val (ax, ay) = metres(ring[i], lat, lng)
                val (bx, by) = metres(ring[(i + 1) % ring.size], lat, lng)
                if ((ay > 0) != (by > 0) && ax + (bx - ax) * (0 - ay) / (by - ay) > 0) inside = !inside
                val length = (bx - ax) * (bx - ax) + (by - ay) * (by - ay)
                val t = if (length == 0.0) 0.0 else (-(ax * (bx - ax) + ay * (by - ay)) / length).coerceIn(0.0, 1.0)
                near = min(near, hypot(ax + t * (bx - ax), ay + t * (by - ay)))
            }
            if (inside) near else -near
        }
        return depths.max()
    }

    /** One circle around each area, a little wider than it. */
    fun circles() = areas.mapIndexed { i, rings ->
        val points = rings.first()
        val lat = (points.minOf { it[1] } + points.maxOf { it[1] }) / 2
        val lng = (points.minOf { it[0] } + points.maxOf { it[0] }) / 2
        Fence("area-$i", lat, lng, points.maxOf { p -> metres(p, lat, lng).let { (x, y) -> hypot(x, y) } } + LEAST)
    }

    companion object {
        /** Android is not reliable with smaller circles. */
        const val LEAST = 150.0
        /** Out is only who is this far out, so that a house on the border does not switch all the time. */
        const val BAND = 150.0

        /** Null for anything that is no area. */
        fun read(coordinates: String): CrewArea? = runCatching {
            fun <T> JSONArray.all(read: (JSONArray) -> T) = (0 until length()).map { read(getJSONArray(it)) }
            val areas = JSONArray(coordinates).all { area -> area.all { ring -> ring.all { doubleArrayOf(it.getDouble(0), it.getDouble(1)) } } }
            require(areas.isNotEmpty() && areas.all { it.isNotEmpty() && it.first().size >= 3 })
            // Android's fences throw for a place that is not on the earth
            require(areas.all { area -> area.all { ring -> ring.all { (lng, lat) -> lng in -180.0..180.0 && lat in -90.0..90.0 } } })
            CrewArea(areas)
        }.getOrNull()

        /** Flat metres from the place to [point]: good enough up to some 100 km. */
        private fun metres(point: DoubleArray, lat: Double, lng: Double) =
            (point[0] - lng) * 111_320 * cos(Math.toRadians(lat)) to (point[1] - lat) * 110_574

        /** In or out, for a place known to within [accuracy] metres. A place too vague to tell changes nothing. */
        fun inside(before: Boolean?, depth: Double, accuracy: Double): Boolean? {
            val clear = accuracy <= 100 || abs(depth) >= accuracy
            return when {
                !clear -> before
                before == null -> depth >= 0
                before -> depth > -BAND
                else -> depth >= 0
            }
        }
        /** How far somebody can go until the answer may change. */
        fun room(inside: Boolean?, depth: Double) = max(LEAST, min(20_000.0, if (inside == true) depth + BAND else abs(depth)))
    }
}

object CrewAreas {
    private const val JOB = 4
    private const val EVERY_MS = 3 * 3600_000L

    /** Android's fences; a test puts its own list here. */
    internal var fence: (Context, List<Fence>) -> Unit = ::toAndroid

    /** The member's choice, null = off. */
    fun set(context: Context, coordinates: String?): Unit = synchronized(CrewAlarms) {
        if (coordinates != CrewStore.areas(context)) {
            forget(context)
            CrewStore.areas(context, coordinates)
            // a last «out» must not stay when nobody watches any more
            if (coordinates == null) say(context, true)
        }
        if (coordinates != null) arm(context)
    }

    fun clear(context: Context) = forget(context)
    private fun forget(context: Context) {
        context.getSystemService(JobScheduler::class.java).cancel(JOB)
        runCatching { LocationServices.getGeofencingClient(context).removeGeofences(intent(context)) }
    }

    /** Sets the fences and looks. After a restart, an update and each start of the app: Android forgets them. */
    fun arm(context: Context, done: () -> Unit = {}) {
        if (CrewStore.areas(context) != null && CrewStore.active(context)) context.getSystemService(JobScheduler::class.java)
            .schedule(JobInfo.Builder(JOB, ComponentName(context, CrewJob::class.java)).setPeriodic(EVERY_MS).setPersisted(true).build())
        check(context, done)
    }

    /** The same without the job, for the job itself: scheduled again, Android would stop the one that runs. */
    fun check(context: Context, done: () -> Unit) {
        val area = CrewStore.areas(context)?.let(CrewArea::read)
        if (area == null || !CrewStore.active(context)) return done()
        if (!CrewChecks.place(context) || !CrewChecks.background(context) || !CrewChecks.locationOn(context)) return done()
        fence(context, area.circles())
        look(context, CrewStore.watch(context), null, done)
    }

    /** Where the phone is now: [known], if Android already said it well enough. [watch]: what it is asked for. */
    @SuppressLint("MissingPermission") fun look(context: Context, watch: String, known: Location?, done: () -> Unit) {
        fun take(place: Location?) { place?.let { seen(context, it.latitude, it.longitude, if (it.hasAccuracy()) it.accuracy.toDouble() else 1_000.0, watch) }; done() }
        if (known != null && known.accuracy <= 100 && SystemClock.elapsedRealtimeNanos() - known.elapsedRealtimeNanos < 60_000_000_000) return take(known)
        try {
            LocationServices.getFusedLocationProviderClient(context).getCurrentLocation(
                CurrentLocationRequest.Builder().setPriority(Priority.PRIORITY_HIGH_ACCURACY).setMaxUpdateAgeMillis(60_000).setDurationMillis(7_000).build(), null)
                .addOnCompleteListener { take((if (it.isSuccessful) it.result else null) ?: known) }
        } catch (_: SecurityException) { done() }
    }

    /** The phone is here. Other areas or another member since [watch]: this place is not for them. */
    fun seen(context: Context, lat: Double, lng: Double, accuracy: Double, watch: String = CrewStore.watch(context)): Unit = synchronized(CrewAlarms) {
        if (CrewStore.watch(context) != watch) return
        val area = CrewStore.areas(context)?.let(CrewArea::read) ?: return
        val depth = area.depth(lat, lng)
        val before = CrewStore.inside(context)
        val now = CrewArea.inside(before, depth, accuracy)
        if (now != null && now != before) {
            CrewStore.inside(context, now)
            say(context, now)
            CrewPhone.tell("state")
        }
        fence(context, listOf(Fence("here", lat, lng, CrewArea.room(now, depth))))
    }

    private fun say(context: Context, inside: Boolean) {
        CrewStore.say(context, "status:", JSONObject().put("available", inside).put("source", "location").put("at", CrewStore.iso(System.currentTimeMillis())))
        CrewSync.now(context)
    }

    @SuppressLint("MissingPermission") private fun toAndroid(context: Context, fences: List<Fence>) {
        val request = GeofencingRequest.Builder().setInitialTrigger(0).addGeofences(fences.map {
            Geofence.Builder().setRequestId(it.id).setCircularRegion(it.lat, it.lng, it.radius.toFloat()).setExpirationDuration(Geofence.NEVER_EXPIRE)
                .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT).build()
        }).build()
        val watch = CrewStore.watch(context)
        try {
            LocationServices.getGeofencingClient(context).addGeofences(request, intent(context)).addOnCompleteListener { taken(context, it.isSuccessful, watch) }
        } catch (_: SecurityException) { taken(context, false, watch) }
    }
    /** Refused, for example without Google's part of the location: then this phone watches nothing, and says so. */
    internal fun taken(context: Context, yes: Boolean, watch: String): Unit = synchronized(CrewAlarms) {
        if (!CrewStore.active(context) || CrewStore.watch(context) != watch || CrewStore.fenced(context) == yes) return
        CrewStore.fenced(context, yes)
        CrewSync.register(context)
        CrewPhone.tell("state")
    }
    /** What it was set for is its address, so a fence of before stays one of before. Play services write the event into it, so it cannot be fixed. */
    internal fun intent(context: Context) = PendingIntent.getBroadcast(context, 0, Intent(context, CrewFenceReceiver::class.java).setData(Uri.fromParts("watch", CrewStore.watch(context), null)),
        PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
}

/** A border of a circle. Only the Google Play services call it. */
class CrewFenceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val watch = intent.data?.schemeSpecificPart ?: return
        if (!CrewStore.active(context) || watch != CrewStore.watch(context)) return
        val event = GeofencingEvent.fromIntent(intent) ?: return
        // the location is off: the station must hear that this phone no longer watches
        if (event.hasError()) return CrewSync.register(context)
        val hold = goAsync()
        CrewAreas.look(context, watch, event.triggeringLocation) { hold?.finish() }
    }
}

class CrewJob : JobService() {
    override fun onStartJob(job: JobParameters): Boolean {
        if (CrewStore.active(this) && CrewSync.outdated(this)) CrewSync.register(this)
        CrewAreas.check(this) { jobFinished(job, false) }
        return true
    }
    override fun onStopJob(job: JobParameters) = false
}
