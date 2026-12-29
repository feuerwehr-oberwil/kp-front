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
    private var ring: String? = null
    private var member = ""

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
        else @Suppress("DEPRECATION") window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        setContentView(R.layout.crew_alarm)
        findViewById<View>(R.id.crew_coming).setOnClickListener { answer(CrewStore.COMING) }
        findViewById<View>(R.id.crew_not_coming).setOnClickListener { answer(CrewStore.NOT_COMING) }
        findViewById<View>(R.id.crew_quiet).setOnClickListener { ring?.let { CrewAlarms.quiet(this, it) } }
        findViewById<View>(R.id.crew_app).setOnClickListener { open() }
        shown = this
        draw()
    }

    /** The alarm that rings, else the one shown until now. Another one without an answer has its line, and its turn after this one. */
    private fun draw() {
        val ring = CrewStore.ringing(this)
        val now = ring?.let { CrewAlarms.shown(this, it) } ?: alarm?.let { if (it.id.isEmpty()) it else CrewStore.alarm(this, it.id) } ?: return finish()
        val rings = ring != null
        val locked = getSystemService(KeyguardManager::class.java).isDeviceLocked
        alarm = now
        this.ring = ring?.token
        member = CrewStore.device(this)
        val others = others()
        say(R.id.crew_more, others.firstOrNull()?.let { getString(R.string.crew_more, listOf(it.title, it.address).filter(String::isNotBlank).joinToString(", ")) }.orEmpty())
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
        if (done || !rings && now.kind == "standdown" && others.isNotEmpty()) main.postDelayed(next, 6_000)
        findViewById<View>(R.id.crew_quiet).visibility = if (rings) View.VISIBLE else View.GONE
        // after the ring the phone goes dark as usual
        if (rings) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
    private fun others() = CrewStore.open(this, System.currentTimeMillis()).filter { it.id != alarm?.id }
    private val next = Runnable {
        alarm = others().firstOrNull()
        if (alarm == null) finish() else draw()
    }
    /** Back on top, for example after the unlocking. */
    override fun onWindowFocusChanged(there: Boolean) { super.onWindowFocusChanged(there); if (there && !isFinishing) draw() }
    private fun say(id: Int, text: String) = findViewById<TextView>(id).run { this.text = text; visibility = if (text.isBlank()) View.GONE else View.VISIBLE }

    private fun answer(answer: String) {
        val id = alarm?.id ?: return
        if (CrewAlarms.answer(this, id, answer, member) != null) CrewSync.now(this)
    }

    private fun open() {
        val id = alarm?.id ?: return
        // another alarm can ring until the phone is unlocked
        val own = ring
        val go = { own?.let { CrewAlarms.quiet(this, it) }; startActivity(CrewAlarms.openIntent(this, id)); finish() }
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
