// The station the app belongs to, and how its page runs.
//
// The page's address IS the station's (https://<station>/), but every file of the page comes out
// of this app: StationFiles answers the web view's requests itself, and only «/api/…» goes over the
// network. So the login is the browser's, unchanged: the station's own cookies in the web view, its
// real origin on every request, one origin for page and API. The station's server never supplies
// code or a document to this page, which is what keeps the native plugins out of its reach: a
// document is refused here, a script by the page's policy (scripts/native-build.ts).
//
// Without a station the page runs at https://localhost and shows the choice (src/native/StationDoor).
package ch.kpfront.app

import android.content.Context
import android.content.Intent
import android.content.res.AssetManager
import android.net.Uri
import android.os.SystemClock
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.core.app.NotificationManagerCompat
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONException
import org.json.JSONObject

object StationAddress {
    const val NONE = "https://localhost"
    private fun prefs(context: Context) = context.getSharedPreferences("station", Context.MODE_PRIVATE)

    /** Null also while the app still clears away the station it left (StationWipe). */
    fun chosen(context: Context): String? = prefs(context).getString("url", null)
    fun name(context: Context): String? = prefs(context).getString("name", null)
    fun save(context: Context, url: String?, name: String?) =
        prefs(context).edit().putString("url", url).putString("name", name).commit()
    /** What the page says, over what the cookies say (Account.kt). A new station starts without it. */
    fun signedOut(context: Context) = prefs(context).getBoolean("signedOut", false)
    fun signedOut(context: Context, yes: Boolean) = prefs(context).edit().putBoolean("signedOut", yes).commit()
    /** From here on no station is chosen, whatever happens to the app before the data is gone. */
    fun leave(context: Context) = prefs(context).edit().clear().putBoolean("leaving", true).commit()
    fun leaving(context: Context) = prefs(context).getBoolean("leaving", false)
    fun left(context: Context) = prefs(context).edit().remove("leaving").commit()

    /** An HTTPS origin and nothing else: no path, user, query or fragment. Null for anything else. */
    fun origin(text: String): String? {
        val uri = runCatching { URI(text.trim()) }.getOrNull() ?: return null
        val host = uri.host?.lowercase(Locale.ROOT) ?: return null
        val plain = uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null && uri.rawPath.orEmpty() in listOf("", "/")
        if (!uri.scheme.equals("https", true) || !plain || !host.contains('.') || host.endsWith(".localhost")) return null
        return "https://$host" + if (uri.port in listOf(-1, 443)) "" else ":${uri.port}"
    }
}

/**
 * Where the next page starts, once: a member's personal link given at the choice of the station (`/crew#…`).
 * ⚠️ The link is a sign-in, so it stays in memory: an app that dies in between starts at «/».
 */
object StationStart {
    private var next: String? = null
    /** Only the page's own addresses: never «/api», which has no page. */
    @Synchronized fun at(origin: String, path: String?) {
        next = path?.takeIf { it.startsWith("/") && StationRoutes.source(origin, origin + it, true) == Source.SHELL }
    }
    @Synchronized fun take(): String? = next.also { next = null }
}

/** Who answers a request of the page. */
enum class Source { NETWORK, CAPACITOR, SHELL, FILE, REFUSED }

object StationRoutes {
    /** Another server on the station's host. Capacitor does not compare the port and would open it in the app. */
    fun neighbour(origin: String, url: String) = source(origin, url, true) == Source.NETWORK && Uri.parse(url).let {
        it.scheme in listOf("http", "https") && it.host.equals(Uri.parse(origin).host, true)
    }

    /**
     * [document]: the page itself or a frame would show the answer. The station's API never does
     * that here: a document from the network would run at the page's own origin.
     */
    fun source(origin: String, url: String, document: Boolean): Source {
        if (url != origin && !url.startsWith("$origin/")) return Source.NETWORK
        val path = url.removePrefix(origin).substringBefore('#').substringBefore('?')
        return when {
            path.startsWith("/_capacitor_") -> Source.CAPACITOR
            path == "/api" || path.startsWith("/api/") ->
                if (document || origin == StationAddress.NONE) Source.REFUSED else Source.NETWORK
            path.substringAfterLast('/').contains('.') -> Source.FILE
            else -> Source.SHELL
        }
    }
}

/** Answers for one page: the files in assets/public, at the station's address. */
class StationFiles(private val assets: AssetManager, private val origin: String, private val capacitor: (WebResourceRequest) -> WebResourceResponse?) {
    fun answer(request: WebResourceRequest): WebResourceResponse? {
        val document = request.isForMainFrame || request.requestHeaders.orEmpty().keys.any { it.equals("Upgrade-Insecure-Requests", true) }
        return when (StationRoutes.source(origin, request.url.toString(), document)) {
            Source.NETWORK -> null
            // what Capacitor does not know must not reach the station either
            Source.CAPACITOR -> capacitor(request) ?: nothing(404, "Not Found")
            Source.SHELL -> file("index.html")
            Source.FILE -> file(request.url.path.orEmpty().trimStart('/'))
            Source.REFUSED -> nothing(403, "Forbidden")
        }
    }

    private fun file(path: String): WebResourceResponse {
        var stream = try { assets.open("public/$path") } catch (_: IOException) { return nothing(404, "Not Found") }
        // the policy in the page names the address it runs at
        if (path == "index.html") stream = stream.use { it.readBytes().toString(Charsets.UTF_8) }.replace(ORIGIN, origin).byteInputStream()
        val type = mime(path)
        val text = type.startsWith("text/") || type == "application/json" || type == "application/manifest+json" || type == "image/svg+xml"
        val headers = mapOf("Cache-Control" to "no-cache", "X-Content-Type-Options" to "nosniff", "Referrer-Policy" to "strict-origin-when-cross-origin")
        return WebResourceResponse(type, if (text) "UTF-8" else null, 200, "OK", headers, stream)
    }

    private companion object { const val ORIGIN = "https://station.invalid" }

    private fun nothing(status: Int, reason: String) = WebResourceResponse(
        "text/plain", "UTF-8", status, reason,
        mapOf("Cache-Control" to "no-store", "Content-Security-Policy" to "sandbox; frame-ancestors 'none'"), ByteArrayInputStream(ByteArray(0)),
    )

    /** The platform's table has gaps on old versions, and a script with a wrong type does not run. */
    private fun mime(path: String) = when (val ending = path.substringAfterLast('.').lowercase(Locale.ROOT)) {
        "html" -> "text/html"
        "js", "mjs" -> "text/javascript"
        "css" -> "text/css"
        "json" -> "application/json"
        "webmanifest" -> "application/manifest+json"
        "wasm" -> "application/wasm"
        "svg" -> "image/svg+xml"
        "woff2" -> "font/woff2"
        else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ending) ?: "application/octet-stream"
    }
}

class StationWebViewClient(
    private val bridge: Bridge, private val origin: String, private val files: StationFiles,
    private val onGone: () -> Boolean, private val onPainted: () -> Unit,
) : BridgeWebViewClient(bridge) {
    override fun onPageCommitVisible(view: WebView, url: String) {
        super.onPageCommitVisible(view, url)
        onPainted()
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = files.answer(request)

    /** The page's own process is gone: Android took its memory, or it crashed. Unanswered, Android ends the whole app. */
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail) =
        super.onRenderProcessGone(view, detail) || onGone()

    /** A link to an API answer would replace the app by an empty page. */
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (StationRoutes.source(origin, url.toString(), true) == Source.REFUSED) return true
        if (!StationRoutes.neighbour(origin, url.toString())) return bridge.launchIntent(url)
        runCatching { bridge.activity.startActivity(Intent(Intent.ACTION_VIEW, url)) }
        return true
    }
}

/** The way in and out for the page (src/native/android/station.ts). */
@CapacitorPlugin(name = "Station")
class Station : Plugin() {
    @PluginMethod fun current(call: PluginCall) = call.resolve(
        JSObject().put("url", StationAddress.chosen(context) ?: JSONObject.NULL).put("name", StationAddress.name(context) ?: JSONObject.NULL))

    /** Whether a KP Front answers at `url`. `take`: the app belongs to it from now on and starts there, at `path`. */
    @PluginMethod fun choose(call: PluginCall) {
        val url = StationAddress.origin(call.getString("url").orEmpty())
            ?: return call.resolve(JSObject().put("ok", false).put("reason", "address"))
        // not on the thread all plugins share: an answer can take a minute
        background.execute {
            val name = try { whileItWakes { stationName(url) } } catch (e: Exception) {
                val reason = if (e is JSONException || e is NotKpFront) "other" else "unreachable"
                return@execute call.resolve(JSObject().put("ok", false).put("reason", reason))
            }
            if (call.getBoolean("take") == true) {
                // the way to another station leads through leave(), which clears the first one's data
                if (StationAddress.chosen(context).let { it != null && it != url } || !StationWipe.finished(context)) {
                    return@execute call.reject("Leave the station first")
                }
                StationAddress.save(context, url, name)
                StationStart.at(url, call.getString("path"))
                restart()
            }
            call.resolve(JSObject().put("ok", true).put("url", url).put("name", name ?: JSONObject.NULL))
        }
    }

    /** The page knows who is signed in: `yes` = somebody is. Only once it is sure, not while it still asks. */
    @PluginMethod fun signedIn(call: PluginCall) {
        val yes = call.getBoolean("yes") ?: return call.reject("yes is missing")
        StationAddress.signedOut(context, !yes)
        call.resolve()
    }

    /** Drop everything of the station on this device: what the page does not use now, the rest at the
     *  restart (StationWipe). The app is at the choice again. */
    @PluginMethod fun leave(call: PluginCall) {
        StationAddress.leave(context)
        StationWipe.ownData(context)
        call.resolve()
        restart()
    }

    private class NotKpFront : IOException()

    /** The station's public settings; a redirect is no answer. */
    private fun stationName(url: String): String? {
        val connection = URL("$url/api/config").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 15_000
            connection.readTimeout = 45_000
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.setRequestProperty("Accept", "application/json")
            when (connection.responseCode) {
                200 -> Unit
                in 500..599 -> throw Asleep()
                else -> throw NotKpFront()
            }
            val body = connection.inputStream.use { it.readUpTo(4_000_000) }
            return JSONObject(String(body, Charsets.UTF_8)).getJSONObject("identity").optString("appName").ifBlank { null }
        } finally { connection.disconnect() }
    }

    private fun restart() = activity.runOnUiThread { activity.window.decorView.post { activity.recreate() } }
}

/** A server error: the station does not run yet, or its database does not. */
internal class Asleep : IOException()

/** Asks again every 3 s for 45 s: the public demo sleeps when nobody uses it, and it answers
 *  with a server error (500) until its database runs. */
internal fun <T> whileItWakes(clock: () -> Long = SystemClock::elapsedRealtime, pause: (Long) -> Unit = Thread::sleep, ask: () -> T): T {
    val until = clock() + 45_000
    while (true) {
        try { return ask() } catch (e: Asleep) { if (clock() >= until) throw e }
        pause(3_000)
    }
}

/**
 * The second half of leaving a station, at the next start of the activity: the old page is gone, so
 * nothing holds its databases open or writes to them. A start that gets killed here does it again.
 */
object StationWipe {
    private var done = CountDownLatch(0)

    /** Alarms, notices, shares and the plan folder. Whether all of it is gone; one that fails does not stop the others. */
    fun ownData(context: Context) = listOf(
        CrewPhone::clear, TruppWatch::clear, Notices::clear, Unsent::clear, AppLock::clear, PlanFolder::forget, Inbox::clear,
        { NotificationManagerCompat.from(it).cancelAll(); true },
    ).map { runCatching { it(context) }.getOrDefault(false) }.all { it }

    /** On the main thread, once the web view exists. */
    fun start(context: Context, web: WebView) {
        if (!StationAddress.leaving(context)) return
        val latch = CountDownLatch(1).also { done = it }
        // `leave` did this, unless the app was killed in between
        val own = ownData(context)
        // the web view's own cache goes with its data below
        val files = context.cacheDir.listFiles().orEmpty().filterNot { it.name.contains("webview", ignoreCase = true) } +
            context.getExternalFilesDir(null)?.listFiles().orEmpty()
        val clean = files.map { it.deleteRecursively() }.all { it } && own
        // not clean: the next start does it again, and until then no station can be taken
        val gone = { if (clean) StationAddress.left(context); latch.countDown() }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            WebStorageCompat.deleteBrowsingData(WebStorage.getInstance(), context.mainExecutorCompat(), gone)
        } else {
            // the page has emptied its caches itself (src/native/android/station.ts): this does not
            WebStorage.getInstance().deleteAllData()
            web.clearCache(true)
            CookieManager.getInstance().removeAllCookies { CookieManager.getInstance().flush(); gone() }
        }
    }

    /** Waits for it, on a background thread. */
    fun finished(context: Context) = done.await(20, TimeUnit.SECONDS) && !StationAddress.leaving(context)
}
