// «Mit … öffnen» in the Einstellungen (web: components/panels/AppLockRow): a cover over the app until its
// person is there. Off unless chosen. It only hides the app: the station's sign-in stays as it is, and
// the alarm of the Überwachung rings and stops without it.
package ch.kpfront.app

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "AppLock")
class AppLock : Plugin() {
    private val keyguard get() = context.getSystemService(KeyguardManager::class.java)
    private lateinit var question: ActivityResultLauncher<Intent>
    /** What to do with the answer; set while the phone's question is open. */
    private var answer: ((Boolean) -> Unit)? = null
    private var cover: View? = null
    /** «Zurück» on the cover leaves the app; it must not reach the page behind it. */
    private val back = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() { activity.moveTaskToBack(true) }
    }

    override fun load() {
        question = bridge.registerForActivityResult(StartActivityForResult()) { result ->
            answer.also { answer = null }?.invoke(result.resultCode == Activity.RESULT_OK)
        }
        hideInRecents()
        if (on(context) && !open) hide()
    }
    override fun handleOnStop() {
        if (!on(context) || answer != null) return
        if (cover == null) left = SystemClock.elapsedRealtime()
        open = false
        hide()
    }
    override fun handleOnStart() {
        if (cover == null) return
        backFirst()
        if (answer != null) return
        if (mayOpen(left, SystemClock.elapsedRealtime())) show() else ask()
    }

    /** `can`: the phone has a code at all. Its own question takes the finger, the face or the code. */
    @PluginMethod fun state(call: PluginCall) =
        call.resolve(JSObject().put("can", keyguard.isDeviceSecure).put("on", on(context)).put("kind", "phone"))

    /** `on` with `reason` and `button`: asks once, so nobody locks an app they cannot open. */
    @PluginMethod fun set(call: PluginCall) = activity.runOnUiThread {
        if (call.getBoolean("on") != true) {
            clear(context)
            hideInRecents()
            return@runOnUiThread call.resolve(JSObject().put("on", false))
        }
        val reason = call.getString("reason") ?: "KP Front"
        val asked = question(reason) { ok ->
            if (ok) prefs(context).edit().putString("reason", reason).putString("button", call.getString("button") ?: "OK").apply()
            open = ok
            hideInRecents()
            call.resolve(JSObject().put("on", ok))
        }
        if (!asked) call.resolve(JSObject().put("on", false))
    }

    /** The phone's own question. False: it has no code. */
    private fun question(reason: String, then: (Boolean) -> Unit): Boolean {
        @Suppress("DEPRECATION") val page = keyguard.createConfirmDeviceCredentialIntent(reason, null) ?: return false
        answer = then
        question.launch(page)
        return true
    }
    /** A phone that lost its code since then would lock its person out: it opens. */
    private fun ask() { if (!question(prefs(context).getString("reason", null).orEmpty()) { if (it) show() }) show() }

    private fun show() {
        (cover?.parent as? ViewGroup)?.removeView(cover)
        cover = null
        back.remove()
        bridge.webView.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        left = null
        open = true
    }
    private fun hide() {
        if (cover != null) return
        val button = Button(context).apply {
            text = prefs(context).getString("button", null)
            setOnClickListener { if (answer == null) ask() }
        }
        val wrap = ViewGroup.LayoutParams.WRAP_CONTENT
        cover = FrameLayout(context).apply {
            setBackgroundColor(ContextCompat.getColor(context, R.color.page))
            isClickable = true
            elevation = 100f
            addView(button, FrameLayout.LayoutParams(wrap, wrap, Gravity.CENTER))
        }
        (activity.window.decorView as ViewGroup).addView(cover, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        bridge.webView.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        context.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(bridge.webView.windowToken, 0)
        button.requestFocus()
        backFirst()
    }
    /** Android asks the newest one first; Capacitor adds its own after this plugin is loaded. */
    private fun backFirst() {
        back.remove()
        activity.onBackPressedDispatcher.addCallback(activity, back)
    }
    /** Android takes the picture for the app switcher before the cover is there. Before 13 it stays visible. */
    private fun hideInRecents() { if (Build.VERSION.SDK_INT >= 33) activity.setRecentsScreenshotEnabled(!on(context)) }

    companion object {
        /** a look at another app does not lock */
        private const val PAUSE_MS = 60_000L
        // of the process, not of the activity: a new process always asks
        private var left: Long? = null
        private var open = false
        fun mayOpen(left: Long?, now: Long) = left != null && now - left < PAUSE_MS

        private fun prefs(context: Context) = context.getSharedPreferences("lock", Context.MODE_PRIVATE)
        private fun on(context: Context) = prefs(context).contains("reason")
        /** Switched off, or the app leaves its station. Whether that is written. */
        fun clear(context: Context) = prefs(context).edit().clear().commit()
    }
}
