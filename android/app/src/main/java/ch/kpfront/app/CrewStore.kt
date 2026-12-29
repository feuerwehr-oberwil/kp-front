// What the phone holds for a member of the crew (docs/crew.md): its id, the key of the alarm texts, the
// alarms, what still has to reach the station, the sound and the areas. All of it in one file of
// preferences, outside every backup, and gone with `clear`. No other file writes there.
//
// The key is made here once and also goes to the station, so it cannot live inside the Android Keystore.
// It lies wrapped by a Keystore key that never leaves the phone.
package ch.kpfront.app

import android.content.Context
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

/** An alarm as this phone got it. [rangAt]: when it last rang here, null = never. */
data class CrewAlarm(
    val id: String, val rev: Long, val kind: String, val title: String, val address: String = "", val text: String = "",
    val group: String = "", val lat: Double? = null, val lng: Double? = null,
    val receivedAt: Long, val rangAt: Long? = null, val answer: String? = null,
) {
    fun json(): JSONObject = JSONObject().put("id", id).put("rev", rev).put("kind", kind).put("title", title).put("address", address)
        .put("text", text).put("group", group).put("lat", lat).put("lng", lng).put("receivedAt", receivedAt).put("rangAt", rangAt).put("answer", answer)

    companion object {
        fun read(json: JSONObject) = CrewAlarm(
            json.getString("id"), json.getLong("rev"), json.getString("kind"), json.getString("title"), json.optString("address"),
            json.optString("text"), json.optString("group"), json.number("lat"), json.number("lng"),
            json.getLong("receivedAt"), if (json.isNull("rangAt")) null else json.getLong("rangAt"), if (json.isNull("answer")) null else json.getString("answer"))
        fun JSONObject.number(key: String) = optDouble(key).takeUnless { it.isNaN() }
    }
}

/** Something the station has to hear. [key] is what a newer one of the same kind replaces. */
data class CrewWord(val key: String, val body: JSONObject, val since: Long) {
    val alarm: String get() = key.substringAfter(':')
}

object CrewStore {
    const val COMING = "coming"
    const val NOT_COMING = "not_coming"
    /** the alarms the phone keeps */
    private const val MOST = 30
    /** A word the station still refuses or does not know after this long is dropped. */
    const val WORD_MS = 24 * 3600_000L

    private fun prefs(context: Context) = context.getSharedPreferences("crew", Context.MODE_PRIVATE)

    /** Is a member signed in here? Everything of the crew does nothing without. */
    fun active(context: Context) = prefs(context).contains("device") && StationAddress.chosen(context) != null
    fun device(context: Context): String = prefs(context).getString("device", null).orEmpty()

    /** The phone's id and its key in base64, made at the first call. A key the phone cannot read any more is made anew. */
    @Synchronized fun identity(context: Context): Pair<String, String> {
        val device = prefs(context).getString("device", null) ?: UUID.randomUUID().toString()
        key(context)?.let { return device to Base64.encodeToString(it, Base64.NO_WRAP) }
        val key = ByteArray(32).also(SecureRandom()::nextBytes)
        prefs(context).edit().putString("device", device).putString("key", vault.wrap(key)).commit()
        return device to Base64.encodeToString(key, Base64.NO_WRAP)
    }
    /** Null when there is none, or when the Keystore lost what wraps it. */
    fun key(context: Context): ByteArray? = prefs(context).getString("key", null)?.let { runCatching { vault.unwrap(it) }.getOrNull() }

    @Synchronized fun clear(context: Context) = prefs(context).edit().clear().commit()

    // --- alarms, newest first

    @Synchronized fun alarms(context: Context): List<CrewAlarm> = list(prefs(context).getString("alarms", null)).mapNotNull { runCatching { CrewAlarm.read(it) }.getOrNull() }
    fun alarm(context: Context, id: String) = alarms(context).firstOrNull { it.id == id }
    /** In its old place when the phone knows it, else on top. */
    @Synchronized fun keep(context: Context, alarm: CrewAlarm) {
        val all = alarms(context)
        val now = if (all.any { it.id == alarm.id }) all.map { if (it.id == alarm.id) alarm else it } else listOf(alarm) + all
        write(context, "alarms", now.take(MOST).map { it.json() })
    }

    /** The alarm that rings now. */
    fun ringing(context: Context) = prefs(context).getString("ringing", null)
    fun ringing(context: Context, id: String?) { prefs(context).edit().putString("ringing", id).commit() }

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

    fun sound(context: Context) = prefs(context).getString("sound", null)?.takeIf { it in CrewSounds.files } ?: CrewSounds.FIRST
    fun sound(context: Context, id: String) { prefs(context).edit().putString("sound", id).commit() }

    /** The member switched the alarms of this phone off. */
    fun muted(context: Context) = prefs(context).getBoolean("muted", false)
    fun muted(context: Context, yes: Boolean) { prefs(context).edit().putBoolean("muted", yes).commit() }

    /** The alarm volume before a ring raised it, null = not raised. On the disk: Android may end the app while it rings. */
    fun volume(context: Context) = prefs(context).getInt("volume", -1).takeIf { it >= 0 }
    fun volume(context: Context, before: Int?) { prefs(context).edit().putInt("volume", before ?: -1).commit() }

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
