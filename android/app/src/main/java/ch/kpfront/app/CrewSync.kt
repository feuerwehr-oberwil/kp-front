// What this phone tells the station for a member of the crew (docs/crew.md): itself, the answers, the receipts
// and «in» or «out». Each word waits in CrewStore until the station has it, over a restart too. It is sent at once
// and, when that fails, by a job of Android (WhenOnline.CREW).
//
// The session is the member's own cookie out of the web view. Only that cookie goes along, and only to /api/crew. Everything
// here belongs to one sign-in: with another cookie nothing is sent, and the end of the session ends it. Nothing here logs.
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

/** [status] 0 = the station itself did not answer. [date]: its time, null = not said. */
data class CrewReply(val status: Int, val body: String = "", val date: Long? = null)

object CrewSync {
    const val COOKIE = "crew_session"
    /** not sent: another member's session, or none */
    private const val NOT_OURS = -1
    /** ⚠️ The station's words for «no session» (backend `app/crew/auth.py`, translated in `app/i18n.py`). They must stay the same there. */
    private val SIGNED_OUT = setOf("Nicht angemeldet", "Not signed in", "Non connecté", "Non connesso")
    private val line = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    /** The network; a test answers itself. */
    internal var ask: (station: String, session: String, method: String, path: String, body: String) -> CrewReply = ::request
    /** The session of now at this station; a test has its own. */
    internal var session: (String) -> String? = { station ->
        CookieManager.getInstance().getCookie("$station/api/crew").orEmpty().split(';').map { it.trim() }.firstOrNull { it.startsWith("$COOKIE=") }?.substringAfter('=')
    }
    private fun mark(session: String) = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(session.toByteArray()), Base64.NO_WRAP)

    /** The last answer to an alarm that the station decided on: its `at`, and what became of it. */
    private val outcomes = ConcurrentHashMap<String, Pair<String, Said>>()
    /** OTHER: another phone of the member said something later, and that holds. */
    enum class Said { SENT, REFUSED, OTHER }
    /** Null = still waiting. */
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

    /** What became of one revision. Said again it replaces what still waits; the station keeps a `rang` once it has it. */
    fun receipt(context: Context, id: String, rev: Long, at: Long, rang: Boolean) {
        CrewStore.say(context, "receipt:$id:$rev", JSONObject().put("alarm_id", id).put("rev", rev)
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
        fun ours() = StationAddress.chosen(context) == station && CrewStore.device(context) == phone
        fun once(method: String, path: String, body: String): CrewReply {
            val now = session(station)
            if (now == null || !ours() || CrewStore.session(context) != mark(now)) return CrewReply(NOT_OURS)
            val reply = ask.invoke(station, now, method, path, body)
            // a page or a refusal of something before the station
            val own = json(reply)?.takeIf { reply.status in 200..299 || it.has("detail") }
            if (own == null) return CrewReply(0)
            synchronized(CrewAlarms) {
                if (!ours()) return CrewReply(NOT_OURS)
                reply.date?.let { CrewStore.serverTime(context, it) }
            }
            return reply
        }
        /** ⚠️ A 401 can come from something before the station. Only when «who am I» gets the station's very words is the sign-in over: a wrong end makes the phone silent. */
        fun ask(method: String, path: String, body: String): CrewReply {
            val reply = once(method, path, body)
            if (reply.status != 401) return reply
            val me = once("GET", "me", "")
            if (me.status == NOT_OURS) return me
            if (me.status != 401 || json(me)?.opt("detail") !in SIGNED_OUT) return CrewReply(0)
            // its alarms and buttons go too
            synchronized(CrewAlarms) { if (ours()) { CrewPhone.clear(context); CrewPhone.tell("state") } }
            return CrewReply(NOT_OURS)
        }
        fun press(word: CrewWord): CrewReply {
            // any reply of the station tells its time
            if (CrewStore.serverTime(context) == null) ask("GET", "me", "").let { if (it.status == 0 || it.status == NOT_OURS) return it }
            val at = synchronized(CrewAlarms) { if (ours()) CrewStore.moment(context, word) else return CrewReply(NOT_OURS) }
            val reply = ask("PUT", "alarms/${URLEncoder.encode(word.alarm, "UTF-8").replace("+", "%20")}/answer", JSONObject().put("answer", word.body.getString("answer")).put("at", at).toString())
            return if (reply.status in 200..299 && holds(reply) == null) CrewReply(0) else reply
        }
        // Somebody presses a button and waits: the answers first. The phone itself last: it may wait for Google.
        val words = CrewStore.words(context).sortedBy { listOf("answer", "status", "receipt", "device").indexOf(it.key.substringBefore(':')) }
        val receipts = words.filter { it.key.startsWith("receipt:") }.take(200)
        for (word in words) {
            val reply = when (word.key.substringBefore(':')) {
                "answer" -> press(word)
                "status" -> ask("PUT", "status", word.body.toString())
                else -> continue
            }
            if (reply.status == NOT_OURS) return true
            // whoever presses or signs in now waits: this is for the word that still stands
            synchronized(CrewAlarms) { if (settled(context, word, reply.status) && word.key.startsWith("answer:")) answered(context, word, reply) }
        }
        if (receipts.isNotEmpty()) {
            val reply = ask("POST", "receipts", JSONArray(receipts.map { it.body }).toString())
            if (reply.status == NOT_OURS) return true
            val unknown = json(reply)?.optJSONArray("unknown")?.let { all -> (0 until all.length()).map(all::getString).toSet() }.orEmpty()
            receipts.forEach { settled(context, it, if (it.body.getString("alarm_id") in unknown) 404 else reply.status) }
        }
        words.firstOrNull { it.key == "device:" }?.let {
            val status = device(context, phone, ::ask)
            if (status == NOT_OURS) return true
            settled(context, it, status)
        }
        CrewPhone.tell("state")
        return CrewStore.words(context).isEmpty()
    }

    /** Null = no JSON object, so nothing the station said. */
    private fun json(reply: CrewReply) = runCatching { JSONObject(reply.body) }.getOrNull()
    /** The member's answer as the station has it now. */
    private fun holds(reply: CrewReply) = json(reply)?.optString("my_answer")?.takeIf { it == CrewStore.COMING || it == CrewStore.NOT_COMING }

    /** The station decided on an answer. */
    private fun answered(context: Context, word: CrewWord, reply: CrewReply) {
        val given = word.body.getString("answer")
        val holds = holds(reply) ?: given
        val said = when (outcome(reply.status)) {
            Outcome.LATER -> return
            Outcome.NEVER -> Said.REFUSED
            Outcome.DONE -> if (holds == given) Said.SENT else Said.OTHER
        }
        outcomes[word.alarm] = word.body.getString("at") to said
        CrewAlarms.settled(context, word.alarm, holds, said == Said.REFUSED)
        CrewPhone.answered(word.alarm, holds, said == Said.SENT, said == Said.REFUSED)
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
            // from here on nothing is confirmed until the station says so
            CrewStore.confirmed(context, null)
            CrewStore.identity(context).second to CrewChecks.all(context)
        }
        val status = ask("PUT", "devices/$phone", JSONObject().put("platform", "android").put("push_token", token!!.ifEmpty { JSONObject.NULL })
            .put("payload_key", key).put("app_version", BuildConfig.VERSION_NAME).put("checks", checks).put("muted", muted).toString()).status
        synchronized(CrewAlarms) { if (status in 200..299 && CrewStore.device(context) == phone) CrewStore.confirmed(context, "${token!!.isNotEmpty()} ${said(checks, muted)}") }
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
            connection.setRequestProperty("Cookie", "$COOKIE=$session")
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("X-Incident-Link", "off")
            if (method != "GET") { connection.doOutput = true; connection.outputStream.use { it.write(body.toByteArray()) } }
            val status = connection.responseCode
            val text = if (status in 200..299) connection.inputStream else connection.errorStream
            CrewReply(status, text?.use { String(it.readUpTo(100_000), Charsets.UTF_8) }.orEmpty(), connection.date.takeIf { it > 0 })
        } catch (_: IOException) { CrewReply(0) } finally { connection.disconnect() }
    }
}
