package ch.kpfront.app

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.webkit.CookieManager
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebResourceRequest
import androidx.appcompat.app.AlertDialog
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.Lifecycle
import androidx.webkit.WebViewCompat
import com.getcapacitor.BridgeActivity
import com.getcapacitor.CapConfig
import com.getcapacitor.ServerPath
import java.net.CookieHandler
import org.json.JSONObject

class MainActivity : BridgeActivity() {
    private val origin by lazy { StationAddress.chosen(this) ?: StationAddress.NONE }
    private var painted = false
    /** the page lost its process while nobody looked */
    private var gone = false
    companion object {
        /** the person looks at the app: the page says what is due (Notices.kt) */
        @Volatile var inFront = false; private set
        private const val AGAIN_MS = 30_000L
        /** uptime when the page last lost its process */
        private var goneAt = 0L
        /** this process already had a web view, which holds the list of its stores (StoreGuard.kt) */
        private var hadPage = false
    }

    override fun onCreate(state: Bundle?) {
        // Android's start picture stays until the page is painted. Without this the window is empty for
        // 2–3 s on a slow phone, black in dark mode. At most 5 s: the page has its own word for a stuck start.
        val until = SystemClock.uptimeMillis() + 5_000
        installSplashScreen().setKeepOnScreenCondition { !painted && SystemClock.uptimeMillis() < until }
        listOf(Station::class.java, PlanFolder::class.java, AreaNetwork::class.java, TruppWatch::class.java, Capture::class.java,
            Inbox::class.java, PhoneSettings::class.java, Feel::class.java, Notices::class.java, Unsent::class.java, AppLock::class.java, CrewPhone::class.java).forEach(::registerPlugin)
        if (Dictates.on(this)) registerPlugin(Dictates::class.java)
        if (Scans.on(this)) registerPlugin(Scans::class.java)
        if (!hadPage) StoreGuard.keep(StoreGuard.list(this), origin)
        hadPage = true
        config = pageConfig()
        // ⚠️ Without a path Capacitor loads the page inside its constructor, before load() below has set
        // who answers: its own server then hands out the page with the placeholder address in its
        // policy, and no script runs. With a path it loads in a later turn of this thread.
        bridgeBuilder.setServerPath(ServerPath(ServerPath.PathType.ASSET_PATH, "public"))
        super.onCreate(state)
    }

    /** The bundled configuration, with the page at the station's own address (Station.kt). */
    private fun pageConfig(): CapConfig {
        val file = assets.open("capacitor.config.json").use { JSONObject(it.reader().readText()) }
        file.put("server", JSONObject().put("hostname", origin.removePrefix("https://")).put("androidScheme", "https")
            .put("appStartPath", StationStart.take()))
        val android = file.optJSONObject("android") ?: JSONObject().also { file.put("android", it) }
        android.put("webContentsDebuggingEnabled", BuildConfig.DEBUG)
        @Suppress("DEPRECATION") return CapConfig(assets, file)
    }

    /** Between the bridge and its first request (see onCreate). */
    override fun load() {
        super.load()
        // Capacitor puts every answer's cookies into the web view, for whatever host the answer names.
        // The probe of an unknown station must leave none behind.
        CookieHandler.setDefault(null)
        StationWipe.start(this, bridge.webView)
        val files = StationFiles(assets, origin) { bridge.localServer.shouldInterceptRequest(it) }
        bridge.webViewClient = StationWebViewClient(bridge, origin, files, ::freshPage) { painted = true }
        ServiceWorkerController.getInstance().setServiceWorkerClient(object : ServiceWorkerClient() {
            override fun shouldInterceptRequest(request: WebResourceRequest) = files.answer(request)
        })
        if (!bridge.isMinimumWebViewInstalled) sayOld()
    }

    /** The app looks right from WebView 111 on (color-mix); 98 runs, but hides buttons. It says so at each start
     *  and never blocks: in an Einsatz a page with missing buttons is better than none. */
    private fun sayOld() {
        val view = WebViewCompat.getCurrentWebViewPackage(this)?.packageName ?: "com.google.android.webview"
        AlertDialog.Builder(this).setTitle(R.string.old_view).setMessage(R.string.old_view_text)
            .setPositiveButton(R.string.old_view_update) { _, _ ->
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$view"))) }
            }
            .setNegativeButton(R.string.old_view_later, null).show()
    }

    /** The page lost its process: start it again in a new web view. What it wrote is on the disk, as after
     *  a reload. False when that happens twice at once: a page that always crashes must not run in a circle.
     *  Behind the lock screen it waits for the person: a page that starts there may open another Einsatz,
     *  and its first word would end the alarms the phone holds (TruppWatch.kt). */
    private fun freshPage(): Boolean {
        val now = SystemClock.uptimeMillis()
        val again = goneAt != 0L && now - goneAt < AGAIN_MS
        goneAt = now
        if (again) return false
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) recreate() else gone = true
        return true
    }

    override fun onStart() {
        super.onStart()
        Unsent.back(this)
        if (gone) recreate()
    }

    /** The web view writes its cookies to the disk only every 30 s. Closed before that, the app would come
     *  back with the session it had before the login or its renewal, and the station refuses that one. */
    override fun onPause() {
        super.onPause()
        inFront = false
        CookieManager.getInstance().flush()
    }

    override fun onStop() {
        super.onStop()
        // a new page in the same place is not left
        if (!isChangingConfigurations) Unsent.left(this)
    }

    override fun onResume() {
        super.onResume()
        inFront = true
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }
}
