// Debug builds only: a push of the crew as the sender would make it, from `adb`, to see and hear the ring.
//   adb shell am broadcast -n ch.kpfront.app/.CrewTrial --es id trial-1 --es k alarm --es title 'Brand mittel' --es address 'Lindenweg 14'
// More extras: `rev`, `text`, `group`, `age` in minutes, `broken` (a text the phone cannot read), `sound`, `delay` in seconds
// (time to lock the phone). A phone without a member gets one, at a station that does not exist.
package ch.kpfront.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Base64
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

class CrewTrial : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        fun word(name: String, otherwise: String = "") = intent.getStringExtra(name) ?: otherwise
        // before the first unlock: any push, the phone cannot open it
        if (!CrewStore.unlocked(context)) { CrewAlarms.receive(context, mapOf("v" to "1", "k" to word("k", "alarm"), "id" to word("id", "x"))); return }
        if (StationAddress.chosen(context) == null) StationAddress.save(context, "https://station.invalid", "Probe")
        val key = Base64.decode(CrewStore.identity(context).second, Base64.NO_WRAP)
        intent.getStringExtra("sound")?.let { CrewStore.sound(context, it) }
        val now = System.currentTimeMillis()
        val (id, rev, kind) = Triple(word("id", "trial-$now"), word("rev", (now / 1000).toString()), word("k", "alarm"))
        val at = (now / 1000 - word("age", "0").toLong() * 60).toString()
        val nonce = ByteArray(12).also(SecureRandom()::nextBytes)
        val seal = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce)); updateAAD("$id|$rev|$kind|$at".toByteArray()) }
        val text = seal.doFinal(JSONObject().put("title", word("title", "Brand mittel")).put("address", word("address", "Lindenweg 14, Musterdorf"))
            .put("text", word("text")).put("group", word("group", "Alarmgruppe 1")).toString().toByteArray())
        if (intent.hasExtra("broken")) text[0] = (text[0] + 1).toByte()
        val push = mapOf("v" to "1", "id" to id, "rev" to rev, "k" to kind, "ts" to at, "n" to Base64.encodeToString(nonce, Base64.NO_WRAP), "c" to Base64.encodeToString(text, Base64.NO_WRAP))
        val hold = goAsync()
        Thread { Thread.sleep(word("delay", "0").toLong() * 1000); CrewAlarms.receive(context.applicationContext, push); hold?.finish() }.start()
    }
}
