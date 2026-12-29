// The alarm over the lock screen (the full-screen intent of CrewAlarms): what, where, and two big answers that need
// no unlocking. It shows only what this phone holds, so it is there at once. Everybody can read a locked phone: the further
// text and the group come after the unlocking. «App öffnen» leads to the page.
package ch.kpfront.app

import android.app.Activity
import android.app.KeyguardManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.format.DateFormat
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import java.util.Date

class CrewScreen : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private var alarm: CrewAlarm? = null
    /** the ring and the sign-in of what stands here: a press is for nothing else */
    private var ring: CrewRinging? = null
    private var member = ""
    private var other: CrewAlarm? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
        else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        setContentView(R.layout.crew_alarm)
        findViewById<View>(R.id.crew_coming).setOnClickListener { answer(CrewStore.COMING) }
        findViewById<View>(R.id.crew_not_coming).setOnClickListener { answer(CrewStore.NOT_COMING) }
        findViewById<View>(R.id.crew_quiet).setOnClickListener { ring?.let { CrewAlarms.quiet(this, it.token) } }
        findViewById<View>(R.id.crew_more).setOnClickListener { other?.let { alarm = it; draw() } }
        findViewById<View>(R.id.crew_app).setOnClickListener { app() }
        shown = this
        draw()
    }

    /**
     * ⚠️ An alarm that waits for an answer stays with its buttons where it is, so that no press is for the wrong one. The other one, also
     * when it rings, is a line above that opens it, and has its turn after this one.
     */
    private fun draw() {
        val ring = CrewStore.ringing(this)
        val before = alarm?.let { if (it.id.isEmpty()) it else CrewStore.alarm(this, it.id) }
        val stays = before?.takeIf { it.id.isNotEmpty() && (it.given != null || open().any { one -> one.id == it.id }) }
        val now = stays ?: ring?.let { CrewAlarms.shown(this, it) } ?: before ?: return finish()
        val rings = ring?.id == now.id
        val locked = getSystemService(KeyguardManager::class.java).isDeviceLocked
        alarm = now
        this.ring = ring
        member = CrewStore.device(this)
        val other = other(ring)
        this.other = other
        say(R.id.crew_more, other?.let { getString(R.string.crew_more, listOf(it.title, it.address).filter(String::isNotBlank).joinToString(", ")) }.orEmpty())
        say(R.id.crew_kind, getString(when (now.kind) { "test" -> R.string.crew_test; "standdown" -> R.string.crew_standdown; else -> R.string.crew_alarm }))
        say(R.id.crew_group, if (locked) "" else now.group)
        say(R.id.crew_time, DateFormat.getTimeFormat(this).format(Date(now.receivedAt)))
        say(R.id.crew_title, now.title)
        say(R.id.crew_address, now.address)
        say(R.id.crew_text, if (locked) "" else now.text)
        val done = now.given != null && !rings
        say(R.id.crew_said, when {
            now.refused -> getString(R.string.crew_refused)
            done -> getString(if (now.answer == CrewStore.COMING) R.string.crew_you_come else R.string.crew_you_do_not)
            else -> ""
        })
        val open = !done && now.kind != "standdown" && now.id.isNotEmpty()
        for (button in intArrayOf(R.id.crew_coming, R.id.crew_not_coming)) findViewById<View>(button).visibility = if (open) View.VISIBLE else View.GONE
        // the word is said: time to read it, then the next one, or the phone goes dark again
        main.removeCallbacks(next)
        if (done || !rings && now.kind == "standdown" && other != null) main.postDelayed(next, 6_000)
        findViewById<View>(R.id.crew_quiet).visibility = if (ring != null) View.VISIBLE else View.GONE
        // after the ring the phone goes dark as usual
        if (ring != null) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
    private fun open() = CrewStore.open(this, System.currentTimeMillis())
    /** The one that rings before one that only waits. */
    private fun other(ring: CrewRinging?) = (listOfNotNull(ring?.let { CrewAlarms.shown(this, it) }) + open()).firstOrNull { it.id != alarm?.id }
    private val next = Runnable {
        alarm = other(CrewStore.ringing(this))
        if (alarm == null) finish() else draw()
    }
    /** Back on top, for example after the unlocking. */
    override fun onWindowFocusChanged(there: Boolean) { super.onWindowFocusChanged(there); if (there && !isFinishing) draw() }
    private fun say(id: Int, text: String) = findViewById<TextView>(id).run { this.text = text; visibility = if (text.isBlank()) View.GONE else View.VISIBLE }

    private fun answer(answer: String) {
        val id = alarm?.id ?: return
        if (CrewAlarms.answer(this, id, answer, member) != null) CrewSync.now(this)
    }

    private fun app() {
        val id = alarm?.id ?: return
        // another alarm can ring until the phone is unlocked
        val own = ring?.takeIf { it.id == id }
        val go = { own?.let { CrewAlarms.quiet(this, it.token) }; startActivity(CrewAlarms.openIntent(this, id)); finish() }
        val lock = getSystemService(KeyguardManager::class.java)
        if (Build.VERSION.SDK_INT < 26 || !lock.isKeyguardLocked) go()
        else lock.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() { override fun onDismissSucceeded() { go() } })
    }

    override fun onDestroy() {
        super.onDestroy()
        main.removeCallbacksAndMessages(null)
        if (shown === this) shown = null
    }

    companion object {
        private var shown: CrewScreen? = null
        /** Something about the alarms changed. */
        fun renew() { shown?.let { it.runOnUiThread { if (!it.isFinishing) it.draw() } } }
    }
}
