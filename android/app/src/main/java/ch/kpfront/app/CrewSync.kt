// What this phone tells the station for a member of the crew (docs/crew.md): itself, the answers, the receipts
// and «in» or «out». Each word waits in CrewStore until the station has it, over a restart too. It is sent at once
// and, when that fails, by a job of Android (WhenOnline.CREW).
//
// The session is the member's own cookie out of the web view. Only that cookie goes along, and only to /api/crew. Everything
// here belongs to one sign-in: with another cookie nothing is sent, and a 401 ends it. Nothing here logs.
package ch.kpfront.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.CookieManager
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/** [status] 0 = the station did not answer. [date]: its time, null = not said. */
data class CrewReply(val status: Int, val body: String = "", val date: Long? = null)

object CrewSync {
    const val COOKIE = "crew_session"
    /** not sent: another member's session, or none */
    private const val NOT_OURS = -1
    private val line = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    /** The network; a test answers itself. */
    internal var ask: (station: String, session: String, method: String, path: String, body: String) -> CrewReply = ::request
    /** The session of now at this station; a test has its own. */
    internal var session: (String) -> String? = { station ->
        CookieManager.getInstance().getCookie("$station/api/crew").orEmpty().split(';').map { it.trim() }.firstOrNull { it.startsWith("$COOKIE=") }?.substringAfter('=')
    }
    private fun mark(session: String) = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(session.toByteArray()), Base64.NO_WRAP)

    /** What became of the last answer to an alarm: its `at`, and whether the station has it or refused it. */
    private val outcomes = ConcurrentHashMap<String, Pair<String, Boolean>>()
    /** True = the station has it, false = it refused it, null = still waiting. */
    fun outcome(id: String, at: String) = outcomes[id]?.takeIf { it.first == at }?.second

    /** The phone belongs to the session of now, with its own id and key. What another sign-in left goes. False = nobody is signed in. */
    fun signIn(context: Context): Boolean = synchronized(CrewAlarms) {
        val now = StationAddress.chosen(context)?.let(session)?.let(::mark) ?: return false
        if (CrewStore.session(context) != now) {
            CrewPhone.clear(context)
            CrewStore.session(context, now)
        }
        CrewStore.identity(context)
        true
    }

    /** This phone and what it found out about itself. Nothing when no member is signed in. */
    fun register(context: Context) {
        if (!CrewStore.active(context)) return
        CrewStore.say(context, "device:", JSONObject())
        now(context)
    }

    fun receipt(context: Context, alarm: CrewAlarm, at: Long, rang: Boolean) {
        CrewStore.say(context, "receipt:${alarm.id}:${alarm.rev}", JSONObject().put("alarm_id", alarm.id).put("rev", alarm.rev)
            .put("device_id", CrewStore.device(context)).put("received_at", CrewStore.iso(at)).put("rang", rang))
        now(context)
    }

    fun later(context: Context) { if (CrewStore.words(context).isNotEmpty()) WhenOnline.CREW.wait(context) }

    /** Sends what waits, now. [done] comes once, after 8 s at the latest: a broadcast may not wait longer. */
    fun now(context: Context, done: () -> Unit = {}) {
        val app = context.applicationContext
        later(app)
        var open = true
        val once = Runnable { if (open) { open = false; done() } }
        main.postDelayed(once, 8_000)
        // the job stays: it may already belong to a newer word, and with nothing left it does nothing
        run(app) { main.post(once) }
    }

    /** One round. [then] hears whether nothing is left to try. */
    fun run(context: Context, then: (Boolean) -> Unit) = line.execute { then(runCatching { round(context) }.getOrDefault(false)) }

    internal fun round(context: Context): Boolean {
        if (!CrewStore.active(context)) return true
        // One round is for one member at one station: whoever signs in meanwhile must not say these words.
        val station = StationAddress.chosen(context) ?: return true
        val phone = CrewStore.device(context)
        fun ask(method: String, path: String, body: String): CrewReply {
            val now = session(station)
            fun ours() = StationAddress.chosen(context) == station && CrewStore.device(context) == phone
            if (now == null || !ours() || CrewStore.session(context) != mark(now)) return CrewReply(NOT_OURS)
            val reply = ask.invoke(station, now, method, path, body)
            synchronized(CrewAlarms) {
                if (!ours()) return CrewReply(NOT_OURS)
                reply.date?.let { CrewStore.serverTime(context, it, System.currentTimeMillis()) }
                // the station ended this sign-in: its alarms and buttons go too
                if (reply.status == 401) { CrewPhone.clear(context); CrewPhone.tell("state") }
            }
            return reply
        }
        // Somebody presses a button and waits: the answers first. The phone itself last: it may wait for Google.
        val words = CrewStore.words(context).sortedBy { listOf("answer", "status", "receipt", "device").indexOf(it.key.substringBefore(':')) }
        val receipts = words.filter { it.key.startsWith("receipt:") }.take(200)
        for (word in words) {
            val status = when (word.key.substringBefore(':')) {
                "answer" -> ask("PUT", "alarms/${URLEncoder.encode(word.alarm, "UTF-8").replace("+", "%20")}/answer", word.body.toString()).status
                "status" -> ask("PUT", "status", word.body.toString()).status
                else -> continue
            }
            if (status == 401 || status == NOT_OURS) return true
            val end = outcome(status)
            if (settled(context, word, status) && word.key.startsWith("answer:") && end != Outcome.LATER) {
                val sent = end == Outcome.DONE
                outcomes[word.alarm] = word.body.getString("at") to sent
                if (!sent) CrewAlarms.refused(context, word.alarm)
                CrewPhone.answered(word.alarm, word.body.getString("answer"), sent, refused = !sent)
            }
        }
        if (receipts.isNotEmpty()) {
            val reply = ask("POST", "receipts", JSONArray(receipts.map { it.body }).toString())
            if (reply.status == 401 || reply.status == NOT_OURS) return true
            val unknown = if (reply.status !in 200..299) emptySet() else runCatching {
                JSONObject(reply.body).getJSONArray("unknown").let { all -> (0 until all.length()).map(all::getString).toSet() }
            }.getOrDefault(emptySet())
            receipts.forEach { settled(context, it, if (it.body.getString("alarm_id") in unknown) 404 else reply.status) }
        }
        words.firstOrNull { it.key == "device:" }?.let {
            val status = device(context, phone, ::ask)
            if (status == 401 || status == NOT_OURS) return true
            settled(context, it, status)
        }
        CrewPhone.tell("state")
        return CrewStore.words(context).isEmpty()
    }

    /**
     * What a status means for a word, the same on the iPhone (CrewCall.outcome). ⚠️ 404 can mean «not yet»: the push of an
     * alarm may overtake the station's own copy of it. So it goes again, like after a fault of the network or the server.
     * NEVER = the station refuses it for good.
     */
    private enum class Outcome { DONE, LATER, NEVER }
    private fun outcome(status: Int) = when (status) {
        in 200..299 -> Outcome.DONE
        0, 404, 408, 425, 429 -> Outcome.LATER
        else -> if (status >= 500) Outcome.LATER else Outcome.NEVER
    }
    /** Whether [word] is off the list. After [CrewStore.WORD_MS] nobody waits for it any more. */
    private fun settled(context: Context, word: CrewWord, status: Int): Boolean {
        if (outcome(status) == Outcome.LATER && System.currentTimeMillis() - word.since < CrewStore.WORD_MS) return false
        return CrewStore.done(context, word)
    }

    private fun device(context: Context, phone: String, ask: (String, String, String) -> CrewReply): Int {
        var token: String? = null
        val answered = CountDownLatch(1)
        PushToken.current(context) { token = it; answered.countDown() }
        // an answer may wait behind this; what Google gives later is there at the next try
        if (!answered.await(5, TimeUnit.SECONDS) || token == null) return 0
        val muted = CrewStore.muted(context)
        // not while the member signs out: this would make a key and channels again
        val (key, checks) = synchronized(CrewAlarms) {
            if (CrewStore.device(context) != phone) return NOT_OURS
            CrewStore.identity(context).second to CrewChecks.all(context)
        }
        val status = ask("PUT", "devices/$phone", JSONObject().put("platform", "android").put("push_token", token!!.ifEmpty { JSONObject.NULL })
            .put("payload_key", key).put("app_version", BuildConfig.VERSION_NAME).put("checks", checks).put("muted", muted).toString()).status
        synchronized(CrewAlarms) { if (CrewStore.device(context) == phone) CrewStore.confirmed(context, if (status in 200..299) "${token!!.isNotEmpty()} ${said(checks, muted)}" else null) }
        return status
    }
    /** What the station knows of this phone, to see when that is old. */
    private fun said(checks: JSONObject, muted: Boolean) = "$checks $muted"
    fun registered(context: Context) = CrewStore.confirmed(context)?.startsWith("true ") == true && CrewStore.words(context).none { it.key == "device:" }
    /** Whether the checks or the member's switch changed since the station heard of them. */
    fun outdated(context: Context) = CrewStore.confirmed(context)?.substringAfter(' ') != said(CrewChecks.all(context), CrewStore.muted(context))

    private fun request(station: String, session: String, method: String, path: String, body: String): CrewReply {
        val connection = URL("$station/api/crew/$path").openConnection() as HttpURLConnection
        return try {
            connection.requestMethod = method
            connection.connectTimeout = 5_000
            connection.readTimeout = 8_000
            // the session goes to this station and nowhere else
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.doOutput = true
            connection.setRequestProperty("Cookie", "$COOKIE=$session")
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("X-Incident-Link", "off")
            connection.outputStream.use { it.write(body.toByteArray()) }
            val status = connection.responseCode
            CrewReply(status, if (status in 200..299) String(connection.inputStream.use { it.readUpTo(100_000) }, Charsets.UTF_8) else "", connection.date.takeIf { it > 0 })
        } catch (_: IOException) { CrewReply(0) } finally { connection.disconnect() }
    }
}
