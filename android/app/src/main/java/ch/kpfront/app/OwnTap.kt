// Taps on the app's own notices (TruppWatch.kt, Unsent.kt). Every app can start MainActivity, with any
// extras: without this another app could end a Trupp's alarm. A pending intent keeps its extras to itself,
// so only the app's own notices know the word.
package ch.kpfront.app

import android.content.Context
import android.content.Intent
import java.util.UUID

object OwnTap {
    private const val WORD = "ch.kpfront.app.word"

    @Synchronized private fun word(context: Context): String {
        val prefs = context.getSharedPreferences("own-tap", Context.MODE_PRIVATE)
        return prefs.getString("word", null) ?: UUID.randomUUID().toString().also { prefs.edit().putString("word", it).commit() }
    }

    fun sign(context: Context, intent: Intent): Intent = intent.putExtra(WORD, word(context))

    /** The extra [name] of a tap on one of the app's notices, once; null when anybody else sent it. */
    fun take(context: Context, intent: Intent, name: String): String? {
        val value = intent.getStringExtra(name) ?: return null
        intent.removeExtra(name)
        return value.takeIf { intent.getStringExtra(WORD) == word(context) }
    }
}
