package ch.kpfront.app

import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.UserManager
import android.provider.Settings
import android.util.Base64
import android.view.View
import android.widget.TextView
import java.io.File
import java.time.Duration
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowAlarmManager
import org.robolectric.shadows.ShadowMediaPlayer
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
class CrewTest {
    private val context: Application = RuntimeEnvironment.getApplication()
    private val manager get() = context.getSystemService(NotificationManager::class.java)
    private val key get() = CrewStore.key(context)!!
    /** what the station was asked, and what it answers */
    private val asked = mutableListOf<Triple<String, String, String>>()
    private var reply: (String) -> CrewReply = { fine() }
    /** The station took it, whatever it was; an answer holds as it was sent. */
    private fun fine(): CrewReply = CrewReply(200, JSONObject().put("stored", 1).put("unknown", JSONArray())
        .put("my_answer", synchronized(asked) { asked.last() }.third.let { runCatching { JSONObject(it).getString("answer") }.getOrNull() }).toString(), clock())
    private fun refusal(status: Int) = CrewReply(status, """{"detail":"Nein"}""", clock())
    /** the station's clock */
    private var clock: () -> Long? = { System.currentTimeMillis() }
    private val now = System.currentTimeMillis()

    @Before fun aMember() {
        // the PC has no Android Keystore
        CrewStore.vault = object : Vault {
            override fun wrap(key: ByteArray) = Base64.encodeToString(key, Base64.NO_WRAP)
            override fun unwrap(text: String) = Base64.decode(text, Base64.NO_WRAP)
        }
        CrewSync.session = { "secret" }
        CrewSync.ask = { _, _, method, path, body -> synchronized(asked) { asked += Triple(method, path, body) }; reply(path) }
        PushToken.ask = { it("token") }
        CrewAreas.fence = { _, _ -> }
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        shadowOf(manager).setNotificationPolicyAccessGranted(true)
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        StationAddress.save(context, "https://station.example", "Musterdorf")
        shadowOf(context.getSystemService(UserManager::class.java)).setUserUnlocked(true)
        assertTrue(CrewSync.signIn(context))
        ShadowMediaPlayer.setMediaInfoProvider { ShadowMediaPlayer.MediaInfo(28_000, 0) }
    }
    @After fun out() { CrewPhone.clear(context) }

    private fun push(kind: String = "alarm", id: String = "a", rev: Long = 100, at: Long = now, title: String = "Brand mittel", key: ByteArray = this.key): Map<String, String> {
        val head = "$id|$rev|$kind|${at / 1000}"
        val nonce = ByteArray(12) { 7 }
        val seal = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce)); updateAAD(head.toByteArray()) }
        val text = seal.doFinal(JSONObject().put("title", title).put("address", "Lindenweg 14").toString().toByteArray())
        return mapOf("v" to "1", "id" to id, "rev" to "$rev", "k" to kind, "ts" to "${at / 1000}", "n" to b64(nonce), "c" to b64(text))
    }
    private fun Triple<String, String, String>.body() = JSONObject(third)
    private fun answers(id: String) = synchronized(asked) { asked.filter { it.second == "alarms/$id/answer" } }.map { it.body() }
    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun receive(push: Map<String, String>, at: Long = now) = CrewAlarms.receive(context, push, at)
    /** Whether the ring service was started since the last look. */
    private fun rang(): Boolean = generateSequence { shadowOf(context).nextStartedService }.any { it.component?.className == CrewRing::class.java.name }
    private fun ringing() = CrewStore.ringing(context)?.id
    private fun alarm(id: String = "a") = CrewStore.alarm(context, id)
    /** The service of the ring of now, as Android would start it. */
    private fun play() = Robolectric.buildService(CrewRing::class.java, Intent().putExtra(CrewAlarms.TOKEN, CrewStore.ringing(context)!!.token)).create().startCommand(0, 1)
    private fun pass(ms: Long) = shadowOf(context.mainLooper).idleFor(Duration.ofMillis(ms))
    private fun receipts() = synchronized(asked) { asked.filter { it.second == "receipts" } }.flatMap { sent -> JSONArray(sent.third).let { all -> (0 until all.length()).map(all::getJSONObject) } }
    private fun press(note: Notification, title: String) = CrewReceiver().onReceive(context, shadowOf(note.actions.single { it.title == title }.actionIntent).savedIntent)
    /** Only the notice can make the sound, and it may not. */
    private fun silent() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        CrewAlarms.channels(context)
        shadowOf(manager).setNotificationsEnabled(false)
    }
    private fun loud() { ShadowAlarmManager.setCanScheduleExactAlarms(true); shadowOf(manager).setNotificationsEnabled(true) }
    /** What somebody can read there. */
    private fun words(view: View): String = when {
        view.visibility != View.VISIBLE -> ""
        view is android.view.ViewGroup -> (0 until view.childCount).joinToString(" ") { words(view.getChildAt(it)) }
        else -> (view as? TextView)?.text?.toString().orEmpty()
    }
    private fun notice(id: String): Notification? = shadowOf(manager).getNotification(id, 82)

    @Test fun `the text of the shared test vector opens, and not with another key or head`() {
        val key = Base64.decode("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=", Base64.DEFAULT)
        val data = mapOf("v" to "1", "id" to "test-0001", "rev" to "2", "k" to "alarm", "ts" to "1798542000", "n" to "AAECAwQFBgcICQoL",
            "c" to "PCCicrGJpzm3Y9X50IccTe6/80CVF3NcbAKW8W4dctNyY8vcnPYwtFbFG4n64ltLzGNCwC+l179N80Vrfs/VupVPsgmno0cSbzGKXditIspM77EWVFlxOpyI/aRYkcz+67w4hcwyvHX9dx5QyOYBvCYFF8WE5wm4Ko04uPLEVCz6PmG02bC5JniRLYEM+GDgWpWXFw8lpGS5c8oblLXL1KS5q2iiBVZxcdKR3Ep/T8IYIfeE")
        val alarm = CrewPush.read(data, key)!!.alarm(context, null, now)
        assertEquals(CrewAlarm("test-0001", 2, "alarm", "Brand mittel, Teststrasse 37", "Musterdorf, Teststrasse 37", "Rauch aus Dachstock – Übung", "Alarmgruppe 1", 47.5, 7.5, now), alarm)
        assertNull(CrewPush.read(data + ("rev" to "3"), key)!!.content)
        assertNull(CrewPush.read(data, ByteArray(32))!!.content)
        assertNull("an operator's push is not the crew's", CrewPush.read(mapOf("url" to "/"), key))
    }

    @Test fun `what each push does`() {
        fun move(kind: String, rev: Long, known: CrewAlarm?, at: Long? = now, server: Long? = now, ringing: Long = -1) = CrewPush("a", rev, kind, at, JSONObject()).move(known, ringing, server)
        val rung = CrewAlarm("a", 5, "alarm", "x", receivedAt = now, rangAt = now, rung = 5)
        assertEquals(CrewPush.Move.RING, move("alarm", 5, null))
        assertEquals("an update this phone never rang for", CrewPush.Move.RING, move("update", 5, null))
        assertEquals("a kind of the future", CrewPush.Move.RING, move("evacuate", 5, null))
        assertEquals("without a time", CrewPush.Move.RING, move("alarm", 5, null, null))
        assertEquals("came late, the next one is in time", CrewPush.Move.RING, move("update", 6, rung.copy(rangAt = null)))
        assertEquals(CrewPush.Move.SHOW, move("update", 6, rung))
        assertEquals(CrewPush.Move.NOTHING, move("alarm", 5, rung))
        assertEquals("called again", CrewPush.Move.RING, move("alarm", 6, rung))
        assertEquals("called again after the stand-down", CrewPush.Move.RING, move("alarm", 6, rung.copy(kind = "standdown")))
        assertEquals(CrewPush.Move.SHOW, move("alarm", 5, null, now - 11 * 60_000))
        assertEquals("old, but the phone does not know the time", CrewPush.Move.RING, move("alarm", 5, null, now - 11 * 60_000, null))
        assertEquals(CrewPush.Move.STAND_DOWN, move("standdown", 6, rung))
        assertEquals("the same that did not sound", CrewPush.Move.RING, move("alarm", 5, rung.copy(rangAt = null, rung = -1)))
        assertEquals("it rings already", CrewPush.Move.NOTHING, move("alarm", 5, rung.copy(rangAt = null, rung = -1), ringing = 5))
        assertEquals("overtaken by the stand-down", CrewPush.Move.NOTHING, move("alarm", 6, rung.copy(rev = 7, kind = "standdown")))
        assertEquals(CrewPush.Move.MESSAGE, move("message", 1, null, now - 11 * 60_000))
    }

    @Test fun `a wrong clock of the phone does not silence an alarm`() {
        // only what is set here, not a receipt that arrives meanwhile
        clock = { null }
        receive(push(), at = now + 5 * 3600_000)
        assertTrue("the station's time is not known", rang())
        CrewStore.serverTime(context, now)
        receive(push(id = "b"), at = now + 5 * 3600_000)
        assertTrue("the phone is five hours ahead", rang())
        receive(push(id = "d", at = now - 11 * 60_000))
        assertFalse(rang())
        assertNotNull("late, and it stands there", notice("d"))
        // a restart can correct the clock: what was measured before is worth nothing
        Settings.Global.putInt(context.contentResolver, Settings.Global.BOOT_COUNT, 7)
        assertNull(CrewStore.serverTime(context))
        receive(push(id = "e", at = now - 11 * 60_000))
        assertTrue("in doubt it rings", rang())
    }

    @Test fun `a push the phone cannot open rings with a general text, and changes nothing the phone knows`() {
        receive(push())
        CrewAlarms.quiet(context)
        rang()
        val before = CrewStore.alarms(context)
        val good = push("standdown", rev = 200)
        for (bad in listOf(push("standdown", rev = 200, key = ByteArray(32)), good + ("k" to "message"), good + ("rev" to "300"), good - "c", good - "id", good - "n", good - "k", mapOf("v" to "1", "k" to "alarm"))) {
            assertTrue(receive(bad))
            assertTrue("$bad", rang())
            assertEquals("", ringing())
            assertEquals(before, CrewStore.alarms(context))
            val note = CrewAlarms.ringNote(context, CrewStore.ringing(context)!!)
            assertEquals("Alarm – App öffnen", note.extras.getString(Notification.EXTRA_TITLE))
            assertEquals("nobody knows which alarm that is", listOf("Ton aus"), note.actions.map { it.title })
            CrewAlarms.quiet(context)
        }
        assertTrue("not the station's either", receipts().all { it.getString("alarm_id") == "a" && it.getLong("rev") == 100L })
        assertNotNull(notice(""))
        CrewAlarms.opened(context)
        assertNull("the app is open now", notice(""))
        // the same alarm, readable
        receive(push(rev = 200))
        assertTrue(rang())
        assertEquals("a", ringing())
    }

    @Test fun `before the first unlock it rings with the general text and touches nothing of the member`() {
        val alarm = push()
        shadowOf(context.getSystemService(UserManager::class.java)).setUserUnlocked(false)
        assertTrue(receive(alarm))
        assertTrue(rang())
        val service = play()
        pass(500)
        assertEquals("", ringing())
        assertEquals("Alarm – App öffnen", CrewAlarms.shown(context, CrewStore.ringing(context)!!).title)
        CrewReceiver().onReceive(context, Intent(CrewAlarms.QUIET).putExtra(CrewAlarms.TOKEN, CrewStore.ringing(context)!!.token))
        assertNull(ringing())
        service.destroy()
        CrewStore.muted(context, true)
        receive(alarm)
        assertFalse("switched off", rang())
        shadowOf(context.getSystemService(UserManager::class.java)).setUserUnlocked(true)
        assertTrue(CrewStore.alarms(context).isEmpty())
        val open = context.createDeviceProtectedStorageContext().getSharedPreferences("crew-open", Context.MODE_PRIVATE).all
        assertEquals("no key, id or word of an alarm lies open", setOf("member", "muted", "volume"), open.filterValues { it != null }.keys - "ring")
    }

    @Test fun `without a member nothing rings, and an operator's push goes on to the plugin`() {
        assertFalse(receive(mapOf("url" to "/?kpn=1")))
        val push = push()
        CrewPhone.clear(context)
        assertTrue(receive(push))
        assertFalse(rang())
        assertTrue(CrewStore.alarms(context).isEmpty())
        assertTrue("no channel of the crew on an operator's phone", manager.notificationChannels.none { it.id.startsWith("crew-") })
    }

    @Test fun `a second alarm rings while the first is open, and the first stays with its answers`() {
        receive(push())
        assertTrue(rang())
        receive(push(id = "b", title = "Verkehrsunfall"))
        assertTrue(rang())
        assertEquals("b", ringing())
        assertEquals(listOf("Ich komme", "Ich komme nicht"), notice("a")!!.actions.map { it.title })
    }

    private fun line(page: CrewScreen, id: Int) = page.findViewById<TextView>(id).let { if (it.visibility == View.VISIBLE) it.text.toString() else "" }

    @Test fun `an alarm that waits for an answer stays on the page while the next one rings`() {
        CrewStore.keep(context, CrewAlarm("old", 1, "alarm", "Vorbei", receivedAt = now - 7 * 3600_000))
        CrewStore.keep(context, CrewAlarm("test", 1, "test", "Probe", receivedAt = now - 11 * 60_000))
        receive(push(id = "a"))
        val page = Robolectric.buildActivity(CrewScreen::class.java).setup().get()
        assertEquals("the old ones are over", "", line(page, R.id.crew_more))
        receive(push(id = "b", title = "Ölspur"))
        shadowOf(context.mainLooper).idle()
        assertEquals("b", ringing())
        assertEquals("Brand mittel", line(page, R.id.crew_title))
        assertEquals("Weiterer Alarm: Ölspur, Lindenweg 14 ›", line(page, R.id.crew_more))
        page.findViewById<View>(R.id.crew_coming).performClick()
        shadowOf(context.mainLooper).idle()
        assertEquals("the press was for the one on the page", "coming", alarm("a")!!.answer)
        assertNull(alarm("b")!!.answer)
        assertEquals("the other one rings on", "b", ringing())
        assertEquals("Du kommst", line(page, R.id.crew_said))
        pass(6_100)
        assertEquals("Ölspur", line(page, R.id.crew_title))
        assertEquals("", line(page, R.id.crew_said) + line(page, R.id.crew_more))
        page.findViewById<View>(R.id.crew_not_coming).performClick()
        assertNull(ringing())
        pass(6_100)
        assertEquals("not_coming", alarm("b")!!.answer)
        assertTrue(page.isFinishing)
    }

    @Test fun `the line opens the other alarm, and «Ton aus» is for the one that rings`() {
        receive(push(id = "a"))
        val page = Robolectric.buildActivity(CrewScreen::class.java).setup().get()
        receive(push(id = "b", title = "Ölspur"))
        shadowOf(context.mainLooper).idle()
        page.findViewById<View>(R.id.crew_more).performClick()
        assertEquals("Ölspur", line(page, R.id.crew_title))
        assertEquals("Weiterer Alarm: Brand mittel, Lindenweg 14 ›", line(page, R.id.crew_more))
        page.findViewById<View>(R.id.crew_more).performClick()
        page.findViewById<View>(R.id.crew_quiet).performClick()
        assertNull(ringing())
        shadowOf(context.mainLooper).idle()
        assertEquals("Brand mittel", line(page, R.id.crew_title))
        assertEquals(View.VISIBLE, page.findViewById<View>(R.id.crew_coming).visibility)
    }

    @Test fun `before the first unlock the page opens without the locked storage, and without answers`() {
        val alarm = push()
        shadowOf(context.getSystemService(UserManager::class.java)).setUserUnlocked(false)
        // Android throws for that storage now, Robolectric does not: so this looks which files somebody opened from here on
        val cache = Class.forName("android.app.ContextImpl")
        ReflectionHelpers.setStaticField(cache, "sSharedPrefsCache", null)
        fun opened() = ReflectionHelpers.getStaticField<Map<String, Map<File, Any>>?>(cache, "sSharedPrefsCache").orEmpty().values.flatMap { it.keys }.map { it.name }
        assertTrue(receive(alarm))
        val page = Robolectric.buildActivity(CrewScreen::class.java).setup().get()
        assertEquals("Alarm – App öffnen", line(page, R.id.crew_title))
        for (id in listOf(R.id.crew_coming, R.id.crew_not_coming, R.id.crew_more)) assertEquals(View.GONE, page.findViewById<View>(id).visibility)
        assertEquals("", ringing())
        page.findViewById<View>(R.id.crew_quiet).performClick()
        assertNull(ringing())
        assertTrue("${opened()}", "crew-open.xml" in opened() && "crew.xml" !in opened())
        shadowOf(context.getSystemService(UserManager::class.java)).setUserUnlocked(true)
    }

    @Test fun `a phone its member switched off stays silent, keeps what arrives, and tells the station`() {
        receive(push(id = "a"))
        assertTrue(rang())
        CrewAlarms.mute(context, true)
        assertNull("the ring ends", ringing())
        assertNull(notice("a"))
        receive(push(id = "b", title = "Ölspur"))
        receive(push("standdown", id = "a", rev = 101))
        receive(push("message", id = "m"))
        assertFalse(rang())
        assertEquals(0, shadowOf(manager).size())
        assertEquals("Ölspur", CrewStore.alarm(context, "b")!!.title)
        waitFor { receipts().any { it.getString("alarm_id") == "b" } }
        assertTrue("without a ring", receipts().filter { it.getString("alarm_id") == "b" }.none { it.getBoolean("rang") })
        CrewStore.say(context, "device:", JSONObject())
        assertTrue(CrewSync.round(context))
        assertTrue(asked.last { it.second.startsWith("devices/") }.body().getBoolean("muted"))
        assertFalse(CrewSync.outdated(context))
        CrewAlarms.mute(context, false)
        assertTrue("the station has to hear it", CrewSync.outdated(context))
        receive(push(id = "c"))
        assertTrue(rang())
        // whoever signs in next starts with a phone that rings
        CrewAlarms.mute(context, true)
        CrewPhone.clear(context)
        CrewSync.signIn(context)
        assertFalse(CrewStore.muted(context))
    }

    @Test fun `an alarm that made no sound rings with its update once it can`() {
        silent()
        receive(push())
        assertNull(alarm()!!.rangAt)
        assertNull(ringing())
        waitFor { receipts().any { !it.getBoolean("rang") } }
        loud()
        receive(push("update", rev = 101))
        assertTrue(rang())
    }

    @Test fun `with the channel switched off a ring counts only when the service plays, whatever other apps play`() {
        shadowOf(context.getSystemService(AudioManager::class.java)).setActivePlaybackConfigurationsFor(listOf(TruppWatch.LOUD))
        CrewAlarms.channels(context)
        manager.getNotificationChannel(CrewAlarms.ringChannel(context)).importance = NotificationManager.IMPORTANCE_NONE
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        receive(push())
        assertNull("no service, no channel", alarm()!!.rangAt)
        CrewAlarms.quiet(context)
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        receive(push("update", rev = 101))
        assertTrue(rang())
        assertNull("not before the tone", alarm()!!.rangAt)
        val service = play()
        pass(300)
        assertNotNull(alarm()!!.rangAt)
        service.destroy()
    }

    @Test fun `where the player does not work the notice makes the sound, and the next push may ring`() {
        ShadowMediaPlayer.setMediaInfoProvider { null }
        ShadowMediaPlayer.setCreateListener { player, _ -> player.release() }
        receive(push())
        val service = play()
        pass(1_500)
        assertEquals(true, CrewStore.ringing(context)?.loud)
        assertNull("nobody knows whether Android plays it", alarm()!!.rangAt)
        service.destroy()
        ShadowMediaPlayer.setCreateListener(null)
        val note = shadowOf(manager).getNotification(null, 81)
        assertTrue("it ends by itself after the minute", note.timeoutAfter in 1..CrewAlarms.RING_MS)
        CrewAlarms.quiet(context)
        waitFor { receipts().any { !it.getBoolean("rang") } }
        rang()
        receive(push("update", rev = 101))
        assertTrue(rang())
    }

    @Test fun `where only the notice can ring an update is silent after an answer, and a new call rings`() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        receive(push())
        CrewAlarms.quiet(context)
        receive(push("update", rev = 101))
        assertEquals("nobody answered yet", "a", ringing())
        CrewAlarms.answer(context, "a", CrewStore.COMING)
        receive(push("update", rev = 102, title = "Brand gross"))
        assertNull(ringing())
        assertEquals("Brand gross", notice("a")!!.extras.getString(Notification.EXTRA_TITLE))
        receive(push(rev = 103))
        assertEquals("a", ringing())
    }

    @Test fun `one receipt for each revision, the certain one`() {
        receive(push())
        receive(push())
        assertTrue("not before the tone", CrewStore.words(context).none { it.key.startsWith("receipt:") } && receipts().isEmpty())
        val service = play()
        pass(500)
        CrewAlarms.quiet(context)
        service.destroy()
        receive(push("update", rev = 101))
        waitFor { receipts().any { it.getLong("rev") == 101L } }
        assertEquals(listOf(100L to true, 101L to false), receipts().map { it.getLong("rev") to it.getBoolean("rang") }.distinct())
    }

    @Test fun `an update that overtakes the first tone takes no receipt away`() {
        receive(push())
        receive(push("update", rev = 101))
        val service = play()
        pass(500)
        CrewAlarms.quiet(context)
        service.destroy()
        waitFor { receipts().map { it.getLong("rev") to it.getBoolean("rang") }.toSet() == setOf(100L to true, 101L to false) }
    }

    @Test fun `a call rings although a silent update came before it, and the newer text stays`() {
        receive(push(rev = 10))
        val service = play()
        pass(500)
        CrewAlarms.quiet(context)
        service.destroy()
        rang()
        receive(push("update", rev = 30, title = "Brand gross"))
        assertFalse(rang())
        receive(push(rev = 20))
        assertTrue(rang())
        assertEquals("Brand gross", CrewAlarms.shown(context, CrewStore.ringing(context)!!).title)
        receive(push(rev = 20))
        assertFalse("it rings already", rang())
    }

    @Test fun `the first unlock leaves a ring alone, a restart ends it`() {
        shadowOf(context.getSystemService(UserManager::class.java)).setUserUnlocked(false)
        receive(push(key = ByteArray(32)))
        shadowOf(context.getSystemService(UserManager::class.java)).setUserUnlocked(true)
        CrewReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertEquals("", ringing())
        CrewStore.ring(context, CrewStore.ring(context)!!.copy(boot = 99))
        CrewReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertNull(CrewStore.ring(context))
    }

    @Test fun `to open one alarm does not silence the one that came meanwhile`() {
        receive(push(id = "a"))
        val lock = shadowOf(context.getSystemService(android.app.KeyguardManager::class.java))
        lock.setKeyguardLocked(true)
        val page = Robolectric.buildActivity(CrewScreen::class.java).setup().get()
        page.findViewById<View>(R.id.crew_app).performClick()
        receive(push(id = "b"))
        lock.setKeyguardLocked(false)
        pass(100)
        assertTrue("the app is open", page.isFinishing)
        assertEquals("b", ringing())
    }

    @Test fun `the end of one ring leaves the next alone`() {
        receive(push())
        val first = CrewStore.ringing(context)!!
        val service = play()
        receive(push(rev = 101))
        val second = CrewStore.ringing(context)!!
        assertEquals("the same alarm, called again", "a", second.id)
        service.withIntent(Intent().putExtra(CrewAlarms.TOKEN, second.token)).startCommand(0, 2)
        val end = Intent(CrewAlarms.QUIET).putExtra(CrewAlarms.TOKEN, first.token)
        CrewReceiver().onReceive(context, end)
        CrewRing.end(first.token)
        // the start of the first ring, given late
        service.withIntent(Intent().putExtra(CrewAlarms.TOKEN, first.token)).startCommand(0, 1)
        pass(500)
        assertEquals(second.token, CrewStore.ringing(context)?.token)
        assertNotNull(alarm()!!.rangAt)
        service.destroy()
    }

    @Test fun `the locked screen gets what and where, and nothing else of the alarm`() {
        receive(push())
        CrewStore.keep(context, alarm()!!.copy(text = "Meldung von Muster", group = "Alarmgruppe 1"))
        for (note in listOf(CrewAlarms.ringNote(context, CrewStore.ringing(context)!!), CrewAlarms.quiet(context).let { notice("a")!! })) {
            assertEquals("Lindenweg 14", note.extras.getString(Notification.EXTRA_TEXT))
            assertFalse(note.extras.keySet().any { "Muster" in "${note.extras.get(it)}" || "gruppe" in "${note.extras.get(it)}" })
        }
        val lock = shadowOf(context.getSystemService(android.app.KeyguardManager::class.java))
        receive(push(rev = 101))
        CrewStore.keep(context, alarm()!!.copy(text = "Meldung von Muster", group = "Alarmgruppe 1"))
        fun page() = Robolectric.buildActivity(CrewScreen::class.java).setup().get().findViewById<android.view.ViewGroup>(android.R.id.content).let(::words)
        lock.setIsDeviceLocked(true)
        page().let { assertTrue(it, "Lindenweg 14" in it && "Muster" !in it && "gruppe" !in it) }
        lock.setIsDeviceLocked(false)
        page().let { assertTrue("unlocked: $it", "Meldung von Muster" in it && "Alarmgruppe 1" in it) }
    }

    @Test fun `an update changes the words of the notice that rings`() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        receive(push())
        assertEquals("the notice alone is loud", true, CrewStore.ringing(context)?.loud)
        receive(push("update", rev = 101, title = "Brand gross"))
        val note = shadowOf(manager).getNotification(null, 81)
        assertEquals("Brand gross", note.extras.getString(Notification.EXTRA_TITLE))
        assertTrue("without a second start of the sound", note.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
    }

    @Test fun `the volume goes back although Android ended the app during the ring`() {
        val audio = context.getSystemService(AudioManager::class.java)
        audio.setStreamVolume(AudioManager.STREAM_ALARM, 5, 0)
        CrewStore.volume(context, 1)
        CrewStore.ring(context, CrewRinging("t", "a", 1, now, Long.MAX_VALUE, 0))
        CrewReceiver().onReceive(context, Intent(CrewAlarms.QUIET).putExtra(CrewAlarms.TOKEN, "t"))
        assertEquals(1, audio.getStreamVolume(AudioManager.STREAM_ALARM))
        assertNull(CrewStore.volume(context))
    }

    @Test fun `the words and buttons of one member never go out in the name of the next`() {
        receive(push())
        val old = CrewAlarms.ringNote(context, CrewStore.ringing(context)!!)
        CrewAlarms.answer(context, "a", CrewStore.COMING)
        val before = CrewStore.device(context)
        CrewSync.now(context)
        waitFor { CrewStore.words(context).isEmpty() }
        CrewSync.session = { "another" }
        asked.clear()
        CrewStore.say(context, "answer:a", CrewStore.press(context, CrewStore.COMING))
        assertTrue(CrewSync.round(context))
        assertEquals("another session takes none of it", emptyList<Any>(), asked)
        CrewSync.signIn(context)
        assertTrue(CrewStore.device(context) != before && CrewStore.words(context).isEmpty() && CrewStore.alarms(context).isEmpty())
        receive(push())
        val now = CrewAlarms.ringNote(context, CrewStore.ringing(context)!!)
        press(old, "Ich komme nicht")
        assertNull("a button of the sign-in before, also with the same alarm on the phone again", alarm()!!.answer)
        press(now, "Ich komme nicht")
        assertEquals("not_coming", alarm()!!.answer)
        waitFor { CrewStore.words(context).isEmpty() }
        asked.clear()
        // and while a round goes on
        for (id in listOf("a", "b")) CrewStore.say(context, "answer:$id", CrewStore.press(context, CrewStore.COMING))
        reply = { if (it.startsWith("alarms/")) { CrewSync.session = { "a third" }; CrewSync.signIn(context) }; fine() }
        CrewSync.round(context)
        assertEquals(1, asked.count { it.second.startsWith("alarms/") })
        assertNull(CrewStore.confirmed(context))
    }

    @Test fun `an ended session takes the alarms and buttons of its sign-in along`() {
        receive(push())
        val note = CrewAlarms.ringNote(context, CrewStore.ringing(context)!!)
        CrewStore.say(context, "device:", JSONObject())
        // a proxy before the station: with its own page, or while the station itself knows the member
        for (me in listOf(CrewReply(401, "<html>"), refusal(401), CrewReply(401, """{"detail":{}}"""), CrewReply(200, "{}"), CrewReply(502))) {
            reply = { if (it == "me") me else refusal(401) }
            assertFalse("it goes again", CrewSync.round(context))
            assertEquals("a", ringing())
        }
        reply = { CrewReply(401, """{"detail":"Nicht angemeldet"}""") }
        CrewSync.round(context)
        assertNull(ringing())
        assertEquals(0, shadowOf(manager).size())
        assertFalse(CrewStore.active(context))
        press(note, "Ich komme")
        assertTrue(CrewStore.words(context).isEmpty())
        // only a 401 is the end of a sign-in
        CrewSync.signIn(context)
        reply = { refusal(403) }
        CrewStore.say(context, "device:", JSONObject())
        CrewSync.round(context)
        assertTrue(CrewStore.active(context))
    }

    @Test fun `a stand-down ends the ring and leaves no answers to give`() {
        receive(push())
        receive(push("standdown", rev = 101))
        assertNull(ringing())
        assertNull(notice("a")!!.actions)
    }

    @Test fun `the ring wants the whole screen, answers without unlocking, and ends after its minute`() {
        receive(push())
        val ring = CrewStore.ringing(context)!!
        val note = CrewAlarms.ringNote(context, ring)
        assertNotNull(note.fullScreenIntent)
        assertEquals(listOf("Ich komme", "Ich komme nicht", "Ton aus"), note.actions.map { it.title })
        assertTrue(note.actions.none { it.isAuthenticationRequired })
        assertEquals("the service makes the sound", CrewAlarms.SCREEN, note.channelId)
        val loud = CrewAlarms.ringNote(context, ring.copy(loud = true))
        assertEquals("crew-alarm-pager", loud.channelId)
        assertTrue(loud.flags and Notification.FLAG_INSISTENT != 0)
        val end = shadowOf(context.getSystemService(AlarmManager::class.java)).scheduledAlarms.single { it.operation != null && shadowOf(it.operation).savedIntent.action == CrewAlarms.QUIET }
        CrewReceiver().onReceive(context, shadowOf(end.operation).savedIntent)
        assertNull(ringing())
        assertNotNull(notice("a"))
    }

    @Test fun `the service plays the chosen sound loud, and the volume goes back`() {
        val audio = context.getSystemService(AudioManager::class.java)
        audio.setStreamVolume(AudioManager.STREAM_ALARM, 1, 0)
        val made = mutableListOf<MediaPlayer>()
        val files = mutableListOf<Any>()
        ShadowMediaPlayer.setMediaInfoProvider { files += it; ShadowMediaPlayer.MediaInfo(28_000, 0) }
        ShadowMediaPlayer.setCreateListener { player, _ -> made += player }
        CrewStore.sound(context, "horn")
        receive(push())
        val service = play()
        assertTrue(made.single().isPlaying && made.single().isLooping)
        val horn = files.last()
        assertTrue(audio.getStreamVolume(AudioManager.STREAM_ALARM) >= audio.getStreamMaxVolume(AudioManager.STREAM_ALARM) * 7 / 10)
        waitFor { receipts().any { it.getBoolean("rang") } }
        audio.mode = AudioManager.MODE_IN_CALL
        pass(500)
        assertEquals("not into an ear", ShadowMediaPlayer.State.END, shadowOf(made.single()).state)
        audio.mode = AudioManager.MODE_NORMAL
        pass(500)
        assertTrue("after the call", made.last().isPlaying && made.size == 2)
        pass(60_000)
        assertNull("a minute", ringing())
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
        service.destroy()
        assertEquals(1, audio.getStreamVolume(AudioManager.STREAM_ALARM))
        for (id in CrewSounds.files.keys) { CrewSounds.player(context, id); assertEquals(id, id == "horn", files.last() == horn) }
    }

    @Test fun `without exact alarms the service may not run from Android 14 on, and the notice rings alone`() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        receive(push())
        assertFalse(rang())
        assertNotNull(shadowOf(manager).getNotification(81))
    }

    @Test fun `another sound is another channel, and the old one goes`() {
        fun rings() = manager.notificationChannels.filter { it.id.startsWith("crew-alarm-") }
        CrewAlarms.channels(context)
        assertEquals(listOf("crew-alarm-pager"), rings().map { it.id })
        CrewStore.sound(context, "siren")
        CrewAlarms.channels(context)
        assertEquals(listOf("crew-alarm-siren"), rings().map { it.id })
        assertTrue(rings().single().sound.toString().endsWith("/raw/crew_siren"))
        CrewStore.sound(context, "no-such-sound")
        assertEquals("pager", CrewStore.sound(context))
    }

    // --- the queue

    private fun waitFor(what: () -> Boolean) { repeat(100) { shadowOf(context.mainLooper).idle(); if (synchronized(asked) { what() }) return; Thread.sleep(20) }; throw AssertionError("did not come") }

    @Test fun `an answer the station does not know yet stays, also over a restart, until it takes it`() {
        reply = { refusal(404) }
        receive(push())
        CrewAlarms.answer(context, "a", CrewStore.COMING)
        assertNull("it ends the ring", ringing())
        assertFalse(CrewSync.round(context))
        assertEquals(1, CrewStore.words(context).count { it.key == "answer:a" })
        // changed their mind meanwhile: only the last word counts
        CrewAlarms.answer(context, "a", CrewStore.NOT_COMING)
        reply = { fine() }
        asked.clear()
        assertTrue(CrewSync.round(context))
        assertEquals("not_coming", asked.last { it.second == "alarms/a/answer" }.body().getString("answer"))
        assertEquals("not_coming", CrewStore.alarm(context, "a")!!.answer)
    }

    @Test fun `an answer the station refuses for good is refused, never sent, and not tried again`() {
        receive(push())
        val page = Robolectric.buildActivity(CrewScreen::class.java).setup().get()
        fun said() = page.findViewById<TextView>(R.id.crew_said).text.toString()
        fun word() = CrewStore.words(context).none { it.key == "answer:a" }
        for (status in listOf(400, 403, 409, 422)) {
            reply = { refusal(status) }
            val at = CrewAlarms.answer(context, "a", CrewStore.COMING)!!
            CrewSync.now(context)
            waitFor { said() == "Die Feuerwehr hat deine Antwort nicht angenommen" && CrewSync.outcome("a", at) != null }
            assertTrue(alarm()!!.refused)
            assertEquals("$status", CrewSync.Said.REFUSED, CrewSync.outcome("a", at))
            assertTrue(word())
            assertEquals("not under the next alarm either", listOf("a"), CrewStore.open(context, now).map { it.id })
        }
        pass(10_000)
        assertFalse("nobody has to look for it", page.isFinishing)
        reply = { fine() }
        assertEquals(View.VISIBLE, page.findViewById<View>(R.id.crew_not_coming).visibility)
        page.findViewById<View>(R.id.crew_not_coming).performClick()
        waitFor { word() }
        assertEquals("Du kommst nicht", said())
        assertEquals("not_coming", alarm()!!.given)
    }

    @Test fun `what is not final, or not the station's own word, goes again until the station takes it`() {
        receive(push())
        CrewStore.keep(context, alarm()!!.copy(answer = CrewStore.COMING))
        CrewStore.say(context, "answer:a", CrewStore.press(context, CrewStore.COMING))
        val at = CrewStore.words(context).single { it.key == "answer:a" }.body.getString("at")
        val proxy = listOf(CrewReply(200, "<html>"), CrewReply(200, "{}"), CrewReply(200, """{"my_answer":null}"""), CrewReply(403), CrewReply(403, "<html>"), CrewReply(302))
        for (no in listOf(0, 404, 408, 425, 429, 500, 503).map(::refusal) + proxy) {
            reply = { if (it == "me") fine() else no }
            assertFalse("$no", CrewSync.round(context))
            assertNull(CrewSync.outcome("a", at))
            assertEquals("coming", alarm()!!.given)
        }
        reply = { fine() }
        assertTrue(CrewSync.round(context))
        assertEquals(CrewSync.Said.SENT, CrewSync.outcome("a", at))
    }

    @Test fun `the phone shows the answer the station holds, not the one it sent`() {
        receive(push())
        reply = { CrewReply(200, """{"my_answer":"not_coming"}""") }
        val at = CrewAlarms.answer(context, "a", CrewStore.COMING)!!
        CrewSync.now(context)
        waitFor { CrewStore.words(context).isEmpty() }
        assertEquals(CrewSync.Said.OTHER, CrewSync.outcome("a", at))
        assertEquals("not_coming", alarm()!!.given)
    }

    @Test fun `of two quick presses the last one holds, also when the station's time goes back in between`() {
        receive(push())
        // the second press comes while the first is on its way
        reply = { path ->
            fine().also { if (path == "alarms/a/answer" && "not_" !in it.body) { CrewStore.serverTime(context, now - 60_000); clock = { now - 60_000 }; CrewAlarms.answer(context, "a", CrewStore.NOT_COMING) } }
        }
        CrewAlarms.answer(context, "a", CrewStore.COMING)
        CrewSync.now(context)
        waitFor { asked.any { it.second == "alarms/a/answer" } }
        CrewSync.now(context)
        waitFor { CrewStore.words(context).isEmpty() }
        val sent = answers("a")
        assertEquals("one after the other", listOf("coming", "not_coming"), sent.map { it.getString("answer") })
        assertTrue(sent[0].getString("at") < sent[1].getString("at"))
        assertEquals("the reply to the first changes nothing", "not_coming", alarm()!!.given)
    }

    @Test fun `a press before the first word of the station takes its time once that is known, and each alarm has its own order`() {
        // the phone is an hour ahead
        clock = { System.currentTimeMillis() - 3600_000 }
        assertNull(CrewStore.serverTime(context))
        CrewStore.say(context, "answer:a", CrewStore.press(context, CrewStore.COMING))
        reply = { CrewReply(0) }
        assertFalse(CrewSync.round(context))
        assertTrue("not with the phone's own time", answers("a").isEmpty())
        // the station's first word comes back, the answer's own reply is lost
        reply = { if (it == "me") fine() else CrewReply(0) }
        assertFalse(CrewSync.round(context))
        reply = { fine() }
        assertTrue(CrewSync.round(context))
        assertEquals("sent again it is the same press", 1, answers("a").map { it.getString("at") }.distinct().size)
        assertTrue(answers("a").last().getString("at") < CrewStore.iso(now - 3500_000))
        assertEquals(setOf("answer", "at"), answers("a").last().keys().asSequence().toSet())
        // the time goes back by a minute: only the same alarm has to be later than its press before
        CrewStore.serverTime(context, now - 3660_000)
        clock = { now - 3660_000 }
        for (id in listOf("a", "b")) CrewStore.say(context, "answer:$id", CrewStore.press(context, CrewStore.NOT_COMING))
        assertTrue(CrewSync.round(context))
        assertTrue(answers("a").last().getString("at") > answers("a").first().getString("at"))
        assertTrue(answers("b").single().getString("at") < answers("a").first().getString("at"))
    }

    @Test fun `an unconfirmed write leaves the phone unregistered until the station has its state of now`() {
        CrewStore.say(context, "device:", JSONObject())
        CrewSync.round(context)
        assertTrue(CrewSync.registered(context))
        // the mute may have arrived, its reply did not
        CrewAlarms.mute(context, true)
        CrewStore.say(context, "device:", JSONObject())
        reply = { assertFalse(CrewSync.registered(context)); CrewReply(0) }
        assertFalse(CrewSync.round(context))
        CrewAlarms.mute(context, false)
        assertFalse(CrewSync.registered(context))
        assertFalse(CrewSync.round(context))
        // a page of something before the station is no confirmation
        reply = { CrewReply(200, "<html>") }
        assertFalse(CrewSync.round(context))
        assertFalse(CrewSync.registered(context))
        reply = { fine() }
        assertTrue(CrewSync.round(context))
        assertFalse(asked.last { it.second.startsWith("devices/") }.body().getBoolean("muted"))
        assertTrue(CrewSync.registered(context))
    }

    @Test fun `a late reply to an older sign-in brings nothing of it back`() {
        val phone = CrewStore.device(context)
        CrewStore.say(context, "device:", JSONObject())
        reply = { CrewSync.session = { "another" }; CrewSync.signIn(context); fine().copy(date = now - 3600_000) }
        CrewSync.round(context)
        assertTrue(CrewStore.device(context) != phone)
        assertNull("its clock", CrewStore.serverTime(context))
        assertNull("its registration", CrewStore.confirmed(context))
        assertTrue("its key", asked.last().body().getString("payload_key") != b64(key))
    }

    @Test fun `a receipt the station cannot place is sent again, one it refuses is not`() {
        val alarm = CrewAlarm("a", 1, "alarm", "x", receivedAt = now)
        CrewStore.say(context, "receipt:a:1", JSONObject().put("alarm_id", "a"))
        CrewStore.say(context, "receipt:b:1", JSONObject().put("alarm_id", "b"))
        reply = { CrewReply(200, """{"stored":1,"unknown":["b"]}""") }
        assertFalse(CrewSync.round(context))
        assertEquals(listOf("receipt:b:1"), CrewStore.words(context).map { it.key })
        reply = { refusal(422) }
        assertTrue(CrewSync.round(context))
        assertTrue(alarm.rangAt == null)
    }

    @Test fun `answers and receipts do not wait for Google's push address`() {
        PushToken.ask = { it(null); assertEquals(listOf("me", "alarms/a/answer", "receipts"), asked.map { sent -> sent.second }) }
        CrewStore.say(context, "device:", JSONObject())
        CrewStore.say(context, "receipt:a:1", JSONObject().put("alarm_id", "a"))
        CrewStore.say(context, "answer:a", CrewStore.press(context, CrewStore.COMING))
        assertFalse(CrewSync.round(context))
        assertEquals(listOf("device:"), CrewStore.words(context).map { it.key })
    }

    @Test fun `the phone registers with its token, key and checks`() {
        CrewStore.say(context, "device:", JSONObject())
        assertFalse(CrewSync.registered(context))
        assertTrue(CrewSync.round(context))
        val body = asked.last().body()
        assertEquals("token", body.getString("push_token"))
        assertEquals(32, Base64.decode(body.getString("payload_key"), Base64.DEFAULT).size)
        assertEquals(setOf("notifications", "loud", "battery", "location"), body.getJSONObject("checks").keys().asSequence().toSet())
        assertTrue(CrewSync.registered(context))
        assertFalse(CrewSync.outdated(context))
        assertTrue(CrewChecks.loud(context))
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        assertTrue("a permission taken away", CrewSync.outdated(context))
        assertFalse(CrewChecks.loud(context))
    }

    // --- «Im Dorf»: a square of about 1.1 km with a hole, and a small one far away

    private val square = "[[[[7.0,47.0],[7.015,47.0],[7.015,47.01],[7.0,47.01],[7.0,47.0]],[[7.006,47.004],[7.009,47.004],[7.009,47.006],[7.006,47.006]]],[[[8.0,47.0],[8.004,47.0],[8.004,47.003],[8.0,47.003]]]]"

    @Test fun `a place is in any of the areas, and not in a hole`() {
        val area = CrewArea.read(square)!!
        assertNull("not on the earth", CrewArea.read("[[[[7.0,91.0],[7.1,47.0],[7.1,47.1]]]]"))
        assertTrue(area.depth(47.002, 7.002) > 100)
        assertTrue(area.depth(47.005, 7.0075) < 0)
        assertTrue(area.depth(47.0015, 8.002) > 100)
        assertEquals(-1105.7, area.depth(47.02, 7.0075), 5.0)
        assertTrue("each corner lies in its circle", area.circles().size == 2 && area.circles()[0].radius in 900.0..1100.0)
        for (bad in listOf("", "[]", "[[]]", "[[[[7,47],[7,48]]]]", "[[[[7]]]]")) assertNull(CrewArea.read(bad))
    }

    @Test fun `a border does not flicker, and a vague place decides nothing`() {
        assertEquals(true, CrewArea.inside(true, -120.0, 20.0))
        assertEquals(false, CrewArea.inside(true, -160.0, 20.0))
        assertEquals(false, CrewArea.inside(false, -10.0, 20.0))
        assertEquals(true, CrewArea.inside(false, 10.0, 20.0))
        assertEquals(true, CrewArea.inside(true, -500.0, 900.0))
        assertEquals("vague, but far away", false, CrewArea.inside(true, -5000.0, 900.0))
        assertNull(CrewArea.inside(null, 300.0, 900.0))
        // nobody can reach the point where the answer changes inside the circle
        assertEquals(450.0, CrewArea.room(true, 300.0), 0.1)
        assertEquals(300.0, CrewArea.room(false, -300.0), 0.1)
    }

    @Test fun `the station hears in or out once per change, and never a place`() {
        val fences = mutableListOf<Fence>()
        CrewAreas.fence = { _, all -> fences += all }
        CrewAreas.set(context, square)
        CrewAreas.seen(context, 47.002, 7.002, 20.0)
        CrewAreas.seen(context, 47.003, 7.002, 20.0)
        CrewAreas.seen(context, 47.05, 7.002, 20.0)
        assertEquals("here", fences.last().id)
        waitFor { asked.any { it.second == "status" && !it.body().getBoolean("available") } }
        CrewAreas.set(context, null)
        waitFor { asked.last { it.second == "status" }.body().getBoolean("available") }
        val said = asked.filter { it.second == "status" }.map { it.body() }
        assertTrue(said.all { it.keys().asSequence().toSet() == setOf("available", "source", "at") })
        assertFalse("nothing of it is left on the disk", context.getSharedPreferences("crew", Context.MODE_PRIVATE).all.toString().contains("47.0"))
    }

    @Test fun `the same areas again keep the answer`() {
        CrewAreas.set(context, square)
        CrewAreas.seen(context, 47.002, 7.002, 20.0)
        CrewAreas.set(context, square)
        assertEquals(true, CrewStore.inside(context))
        CrewAreas.set(context, JSONArray(square).apply { remove(1) }.toString())
        assertNull(CrewStore.inside(context))
    }

    @Test fun `a border of an area that is no longer watched says nothing`() {
        CrewAreas.set(context, square)
        val old = CrewStore.watch(context)
        assertEquals(old, CrewStore.watch(context))
        CrewAreas.set(context, JSONArray(square).apply { remove(1) }.toString())
        assertTrue("another area", CrewStore.watch(context) != old)
        val other = CrewStore.watch(context)
        val fence = shadowOf(CrewAreas.intent(context))
        CrewPhone.clear(context)
        CrewSync.signIn(context)
        CrewAreas.set(context, JSONArray(square).apply { remove(1) }.toString())
        assertTrue("another sign-in", CrewStore.watch(context) != other)
        CrewAreas.intent(context)
        assertEquals("the old fence stays the old one", other, fence.savedIntent.data!!.schemeSpecificPart)
        asked.clear()
        CrewFenceReceiver().onReceive(context, Intent().setData(Uri.fromParts("watch", other, null)))
        CrewAreas.seen(context, 47.002, 7.002, 20.0, other)
        CrewAreas.taken(context, false, other)
        assertTrue("fences refused for somebody else", CrewStore.fenced(context))
        assertNull(CrewStore.inside(context))
        assertTrue(CrewStore.words(context).none { it.key == "status:" } && asked.isEmpty())
    }

    @Test fun `leaving the station takes the member's part along`() {
        receive(push())
        CrewStore.sound(context, "bell")
        assertTrue(StationWipe.ownData(context))
        assertTrue(context.getSharedPreferences("crew", Context.MODE_PRIVATE).all.isEmpty())
        assertTrue(context.createDeviceProtectedStorageContext().getSharedPreferences("crew-open", Context.MODE_PRIVATE).all.isEmpty())
        assertFalse(CrewStore.active(context))
    }
}
