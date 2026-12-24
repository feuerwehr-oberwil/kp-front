// Who is signed in, for what waits on the phone for one person (Inbox.kt). Read from the session's
// cookies and not checked: it sorts, it opens nothing. A sign-out without a network leaves the cookies, so
// the page says it as well (Station.signedIn).
package ch.kpfront.app

import android.content.Context
import android.util.Base64
import android.webkit.CookieManager
import org.json.JSONObject

object Account {
    /** The account's id at the station, null when nobody is signed in. */
    fun current(context: Context) = StationAddress.chosen(context)?.takeUnless { StationAddress.signedOut(context) }?.let { named(CookieManager.getInstance().getCookie(it)) }

    /** The longer-lived cookie second: the first one ends after minutes without a network. */
    fun named(cookies: String?): String? {
        val all = cookies.orEmpty().split(';').associate { it.substringBefore('=').trim() to it.substringAfter('=', "").trim() }
        return listOf("access_token", "refresh_token").firstNotNullOfOrNull { all[it]?.let(::subject) }
    }
    private fun subject(token: String) = runCatching {
        JSONObject(String(Base64.decode(token.split('.')[1], Base64.URL_SAFE), Charsets.UTF_8)).getString("sub")
    }.getOrNull()
}
