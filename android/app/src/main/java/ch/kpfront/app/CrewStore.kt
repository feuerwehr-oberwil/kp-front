// What the phone holds for a member of the crew (docs/crew.md): its id, the key of the alarm texts, the
// alarms, what still has to reach the station, the sound and the areas. All of it in one file of
// preferences, outside every backup, and gone with `clear`. No other file writes there.
//
// The key is made here once and also goes to the station, so it cannot live inside the Android Keystore.
// It lies wrapped by a Keystore key that never leaves the phone.
package ch.kpfront.app

import android.content.Context
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

/** An alarm as this phone got it. [rev]: the newest whose text it took. [rung]: the newest that sounded here for sure. [rangAt]: when,
 *  null = the last call of it did not. [refused]: the station will never take [answer]. */
data class CrewAlarm(
    val id: String, val rev: Long, val kind: String, val title: String, val address: String = "", val text: String = "",
    val group: String = "", val lat: Double? = null, val lng: Double? = null,
    val receivedAt: Long, val rangAt: Long? = null, val answer: String? = null, val rung: Long = -1, val refused: Boolean = false,
) {
    /** The answer that counts. */
    val given get() = answer.takeUnless { refused }

    fun json(): JSONObject = JSONObject().put("id", id).put("rev", rev).put("kind", kind).put("title", title).put("address", address)
        .put("text", text).put("group", group).put("lat", lat).put("lng", lng).put("receivedAt", receivedAt).put("rangAt", rangAt).put("answer", answer).put("rung", rung).put("refused", refused)

    companion object {
        fun read(json: JSONObject) = CrewAlarm(
            json.getString("id"), json.getLong("rev"), json.getString("kind"), json.getString("title"), json.optString("address"),
            json.optString("text"), json.optString("group"), json.number("lat"), json.number("lng"),
            json.getLong("receivedAt"), if (json.isNull("rangAt")) null else json.getLong("rangAt"), if (json.isNull("answer")) null else json.getString("answer"), json.optLong("rung", -1), json.optBoolean("refused"))
        fun JSONObject.number(key: String) = optDouble(key).takeUnless { it.isNaN() }
    }
}

/** Something the station has to hear. [key] is what a newer one of the same kind replaces. */
data class CrewWord(val key: String, val body: JSONObject, val since: Long) {
    val alarm: String get() = key.substringAfter(':')
}

/**
 * The ring of this minute. [token] is its own: what was meant for an earlier ring does not touch it. [id] of the alarm,
 * "" = the general one, called with [rev]. [since] by the clock, [until] and [boot]: a restart ends it. [loud]: the notice makes the sound.
 */
data class CrewRinging(val token: String, val id: String, val rev: Long, val since: Long, val until: Long, val boot: Int, val loud: Boolean = false)

object CrewStore {
    const val COMING = "coming"
    const val NOT_COMING = "not_coming"
    /** the alarms the phone keeps */
    private const val MOST = 30
    /** A word the station still refuses or does not know after this long is dropped. */
    const val WORD_MS = 24 * 3600_000L

    private fun prefs(context: Context) = context.getSharedPreferences("crew", Context.MODE_PRIVATE)

    /** ⚠️ Readable before the first unlock after a restart: never a session, a key or a word of an alarm. */
    private fun open(context: Context) = context.createDeviceProtectedStorageContext().getSharedPreferences("crew-open", Context.MODE_PRIVATE)
    /** Until the first unlock Android gives out nothing but [open]. */
    fun unlocked(context: Context) = context.getSystemService(UserManager::class.java).isUserUnlocked

    /** Is a member signed in here? Everything of the crew does nothing without. */
    fun active(context: Context) = if (unlocked(context)) prefs(context).contains("device") && StationAddress.chosen(context) != null else open(context).getBoolean("member", false)
    /** The phone's id at the station. Each sign-in gets its own, so it also names the sign-in. "" = none, or before the first unlock. */
    fun device(context: Context): String = if (unlocked(context)) prefs(context).getString("device", null).orEmpty() else ""

    /** The phone's id and its key in base64, made at the first call. A key the phone cannot read any more is made anew. */
    @Synchronized fun identity(context: Context): Pair<String, String> {
        val device = prefs(context).getString("device", null) ?: UUID.randomUUID().toString()
        key(context)?.let { return device to Base64.encodeToString(it, Base64.NO_WRAP) }
        val key = ByteArray(32).also(SecureRandom()::nextBytes)
        prefs(context).edit().putString("device", device).putString("key", vault.wrap(key)).commit()
        open(context).edit().putBoolean("member", true).commit()
        return device to Base64.encodeToString(key, Base64.NO_WRAP)
    }
    /** Null when there is none, or when the Keystore lost what wraps it. */
    fun key(context: Context): ByteArray? = prefs(context).getString("key", null)?.let { runCatching { vault.unwrap(it) }.getOrNull() }

    @Synchronized fun clear(context: Context) = open(context).edit().clear().commit() and prefs(context).edit().clear().commit()

    /** Fingerprint of the session this sign-in belongs to (CrewSync.kt). */
    fun session(context: Context) = prefs(context).getString("session", null)
    fun session(context: Context, mark: String) { prefs(context).edit().putString("session", mark).commit() }

    /**
     * The station's time by its last answer since the phone started, null = this phone cannot tell. ⚠️ Never by the phone's
     * clock: that can change, and a restart corrects it.
     */
    fun serverTime(context: Context): Long? = prefs(context).run {
        if (getInt("serverBoot", -1) != boot(context)) null else getLong("server", 0) + SystemClock.elapsedRealtime() - getLong("serverUp", 0)
    }
    fun serverTime(context: Context, server: Long) {
        prefs(context).edit().putLong("server", server).putLong("serverUp", SystemClock.elapsedRealtime()).putInt("serverBoot", boot(context)).apply()
    }
    fun boot(context: Context) = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, 0)

    /** An answer as it waits. `up` and `boot` say when it was pressed without the phone's clock. */
    fun press(context: Context, answer: String): JSONObject = JSONObject().put("answer", answer).put("at", iso(System.currentTimeMillis()))
        .put("up", SystemClock.elapsedRealtime()).put("boot", boot(context))
    /**
     * When [word], an answer, was pressed, for the station: by its time, where the phone can tell. Sent again it keeps its moment,
     * and the next press for the same alarm is always later.
     */
    @Synchronized fun moment(context: Context, word: CrewWord): String {
        val all = JSONObject(prefs(context).getString("pressed", null) ?: "{}")
        val last = all.optJSONObject(word.alarm)
        val same = last?.getString("press") == word.body.toString()
        val sure = last?.getBoolean("sure") == true
        val time = serverTime(context)?.takeIf { word.body.getInt("boot") == boot(context) }?.let { it - SystemClock.elapsedRealtime() + word.body.getLong("up") }
        if (same && (sure || time == null)) return iso(last!!.getLong("at"))
        val at = maxOf(time ?: word.since, if (sure) last!!.getLong("at") + 1 else 0)
        all.remove(word.alarm)
        all.put(word.alarm, JSONObject().put("press", word.body.toString()).put("at", at).put("sure", time != null))
        while (all.length() > MOST) all.remove(all.keys().next())
        prefs(context).edit().putString("pressed", all.toString()).commit()
        return iso(at)
    }

    // --- alarms, newest first

    @Synchronized fun alarms(context: Context): List<CrewAlarm> = list(prefs(context).getString("alarms", null)).mapNotNull { runCatching { CrewAlarm.read(it) }.getOrNull() }
    fun alarm(context: Context, id: String) = alarms(context).firstOrNull { it.id == id }
    /** Without an answer, as long as the station takes one: 6 hours, a test 10 minutes (docs/crew.md). None before the first unlock. */
    fun open(context: Context, now: Long): List<CrewAlarm> = if (!unlocked(context)) emptyList() else alarms(context).filter {
        it.given == null && it.kind != "standdown" && now - it.receivedAt < if (it.kind == "test") 10 * 60_000L else 6 * 3600_000L
    }
    /** In its old place when the phone knows it, else on top. */
    @Synchronized fun keep(context: Context, alarm: CrewAlarm) {
        val all = alarms(context)
        val now = if (all.any { it.id == alarm.id }) all.map { if (it.id == alarm.id) alarm else it } else listOf(alarm) + all
        write(context, "alarms", now.take(MOST).map { it.json() })
    }

    /** The last ring that nobody ended yet, also one that a restart or Android cut off. */
    fun ring(context: Context) = open(context).getString("ring", null)?.let(::JSONObject)?.run {
        CrewRinging(getString("token"), getString("id"), getLong("rev"), getLong("since"), getLong("until"), getInt("boot"), getBoolean("loud"))
    }
    fun ring(context: Context, ring: CrewRinging?) {
        val text = ring?.run { JSONObject().put("token", token).put("id", id).put("rev", rev).put("since", since).put("until", until).put("boot", boot).put("loud", loud).toString() }
        open(context).edit().putString("ring", text).commit()
    }
    /** The ring that goes on now. */
    fun ringing(context: Context) = ring(context)?.takeIf { it.boot == boot(context) && SystemClock.elapsedRealtime() < it.until }

    // --- words for the station: `answer:<alarm>`, `receipt:<alarm>:<rev>`, `status:`, `device:`

    @Synchronized fun words(context: Context): List<CrewWord> = list(prefs(context).getString("words", null)).map { CrewWord(it.getString("key"), it.getJSONObject("body"), it.getLong("since")) }
    @Synchronized fun say(context: Context, key: String, body: JSONObject, now: Long = System.currentTimeMillis()) =
        words(context, words(context).filter { it.key != key } + CrewWord(key, body, now))
    /** [word] is done, unless a newer one took its place meanwhile. Whether it was still this one. */
    @Synchronized fun done(context: Context, word: CrewWord): Boolean {
        val before = words(context)
        val now = before.filterNot { it.key == word.key && it.since == word.since && it.body.toString() == word.body.toString() }
        if (now.size == before.size) return false
        words(context, now)
        return true
    }
    private fun words(context: Context, words: List<CrewWord>) =
        write(context, "words", words.map { JSONObject().put("key", it.key).put("body", it.body).put("since", it.since) })

    // --- the rest

    fun sound(context: Context) = open(context).getString("sound", null)?.takeIf { it in CrewSounds.files } ?: CrewSounds.FIRST
    fun sound(context: Context, id: String) { open(context).edit().putString("sound", id).commit() }

    /** The member switched the alarms of this phone off. */
    fun muted(context: Context) = open(context).getBoolean("muted", false)
    fun muted(context: Context, yes: Boolean) { open(context).edit().putBoolean("muted", yes).commit() }

    /** The alarm volume before a ring raised it, null = not raised. On the disk: Android may end the app while it rings. */
    fun volume(context: Context) = open(context).getInt("volume", -1).takeIf { it >= 0 }
    fun volume(context: Context, before: Int?) { open(context).edit().putInt("volume", before ?: -1).commit() }

    /** What the station last confirmed about this phone (CrewSync.kt), null = nothing. */
    fun confirmed(context: Context) = prefs(context).getString("confirmed", null)
    fun confirmed(context: Context, what: String?) { prefs(context).edit().putString("confirmed", what).commit() }

    /** GeoJSON coordinates of a MultiPolygon, null = the phone watches nothing. */
    fun areas(context: Context) = prefs(context).getString("areas", null)
    /** In one of the areas? Null = not known yet. */
    fun inside(context: Context) = if (prefs(context).contains("inside")) prefs(context).getBoolean("inside", false) else null
    /** Other areas start without an answer. */
    fun areas(context: Context, areas: String?) { prefs(context).edit().putString("areas", areas).remove("inside").commit() }
    fun inside(context: Context, inside: Boolean) { prefs(context).edit().putBoolean("inside", inside).commit() }

    /** What is watched now, and for whom: an answer about anything older is dropped. */
    fun watch(context: Context) = "${device(context)} ${areas(context).hashCode()}"

    /** Whether Android took the last fences; true before the first ones. */
    fun fenced(context: Context) = prefs(context).getBoolean("fenced", true)
    fun fenced(context: Context, yes: Boolean) { prefs(context).edit().putBoolean("fenced", yes).commit() }

    /** Whether the system was asked for [what] before: after a refusal only the settings page helps. */
    fun asked(context: Context, what: String) = prefs(context).getBoolean("asked-$what", false).also { prefs(context).edit().putBoolean("asked-$what", true).apply() }

    private fun list(text: String?) = JSONArray(text ?: "[]").let { all -> (0 until all.length()).map(all::getJSONObject) }
    private fun write(context: Context, key: String, items: List<JSONObject>) { prefs(context).edit().putString(key, JSONArray(items).toString()).commit() }

    /** ISO 8601 in UTC (java.time needs Android 8). */
    fun iso(time: Long): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(time))

    /** Wraps the key for the disk. A test on the PC has no Android Keystore and puts its own here. */
    internal var vault: Vault = KeystoreVault
}

internal interface Vault { fun wrap(key: ByteArray): String; fun unwrap(text: String): ByteArray }

private object KeystoreVault : Vault {
    private const val NAME = "crew"
    /** Usable while the phone is locked: the alarm comes then. */
    private fun secret(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(NAME, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        }.generateKey()
    }
    override fun wrap(key: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, secret()) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal(key), Base64.NO_WRAP)
    }
    override fun unwrap(text: String): ByteArray {
        val all = Base64.decode(text, Base64.NO_WRAP)
        return Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, all, 0, 12)) }.doFinal(all, 12, all.size - 12)
    }
}
