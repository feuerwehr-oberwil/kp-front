// «Teilen» from another app into this one (src/lib/native/features.ts · Inbox). ShareActivity copies
// what was shared into the app's own folder and opens the app; the page asks where it belongs.
package ch.kpfront.app

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.content.IntentCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import kotlin.concurrent.thread

@CapacitorPlugin(name = "Inbox")
class Inbox : Plugin() {
    /** One item per share, oldest first: its files, and what was shared as text. `others`: how many wait for somebody else. */
    @PluginMethod fun list(call: PluginCall) {
        val account = Account.current(context)
        val (own, others) = boxes(context).partition { belongs(it, account) }
        // whoever sees it first has it
        own.map { File(it, "account") }.filter { !it.isFile }.forEach { it.writeText(account.orEmpty()) }
        val items = own.map { box ->
            val files = File(box, "files").listFiles().orEmpty().sortedBy { it.name }.flatMap { it.listFiles().orEmpty().toList() }
                .map { JSObject().put("path", it.absolutePath).put("name", it.name).put("mime", mimeOf(it.name)) }
            JSObject().put("id", box.name).put("at", box.name.toLong()).put("files", JSArray(files))
                .apply { File(box, "note").takeIf { it.isFile }?.let { put("note", it.readText()) } }
        }
        call.resolve(JSObject().put("items", JSArray(items)).put("others", others.size))
    }

    @PluginMethod fun remove(call: PluginCall) {
        val ids = call.getArray("ids")?.toList<Any>().orEmpty().map { it.toString() }
        val account = Account.current(context)
        boxes(context).filter { it.name in ids && belongs(it, account) }.forEach { it.deleteRecursively() }
        call.resolve()
    }

    override fun handleOnNewIntent(intent: Intent) {
        if (intent.action == SHARED) notifyListeners("shared", JSObject(), true)
    }

    companion object {
        const val SHARED = "ch.kpfront.app.SHARED"
        private val ID = Regex("""\d{13}""")
        private const val LIMIT = 100_000_000L // the server's own limit (media.py)
        private fun folder(context: Context) = File(context.filesDir, "inbox")
        /** Whether nothing is left. */
        fun clear(context: Context) = folder(context).deleteRecursively()
        private fun boxes(context: Context) = folder(context).listFiles().orEmpty().filter { it.isDirectory && ID.matches(it.name) }.sortedBy { it.name }
        /** To the account that was signed in when it was shared; to whoever signs in next if nobody was. */
        fun belongs(box: File, account: String?) =
            account != null && File(box, "account").let { !it.isFile || it.readText() == account }
        private fun mimeOf(name: String) =
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

        /** Takes over one share. The answer: how many of its files are here. Nothing of it is nothing. */
        fun take(context: Context, uris: List<Uri>, type: String?, note: String?, account: String? = null): Int {
            var at = System.currentTimeMillis()
            while (File(folder(context), "$at").exists()) at++
            // «.part» until all of it is there: `list` never shows half a share
            val part = File(folder(context), "$at.part").apply { mkdirs() }
            val taken = uris.withIndex().count { (i, uri) -> takeFile(context, uri, type, File(part, "files/%03d".format(i))) }
            note?.take(100_000)?.let { File(part, "note").writeText(it) }
            account?.let { File(part, "account").writeText(it) }
            if (taken == 0 && note == null || !part.renameTo(File(folder(context), "$at"))) part.deleteRecursively()
            return taken
        }

        /** Only another app's content: never a path, never a file of our own. */
        private fun takeFile(context: Context, uri: Uri, type: String?, box: File): Boolean {
            if (uri.scheme != ContentResolver.SCHEME_CONTENT || uri.authority.orEmpty().substringAfterLast('@').startsWith(context.packageName)) return false
            val mime = runCatching { context.contentResolver.getType(uri) }.getOrNull() ?: type
            val shown = runCatching {
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
            }.getOrNull()
            val ending = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
            val name = safeFileName(shown, "Geteilt").let { if (!it.contains('.') && ending != null) "$it.$ending" else it }
            return try {
                check(box.mkdirs())
                requireNotNull(context.contentResolver.openInputStream(uri)).use { from -> File(box, name).outputStream().use { from.copyUpTo(LIMIT, it) } }
                true
            } catch (_: Exception) { box.deleteRecursively(); false }
        }
    }
}

/** The share sheet's «KP Front». It only copies; the granted access ends with this activity. */
class ShareActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state != null) return finish()
        val uris = when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            else -> emptyList()
        }.take(20)
        val note = intent.getStringExtra(Intent.EXTRA_TEXT)?.takeIf { it.isNotBlank() }
        val account = Account.current(this)
        thread {
            val taken = Inbox.take(applicationContext, uris, intent.type, note, account)
            runOnUiThread {
                if (taken < uris.size || uris.isEmpty() && note == null) Toast.makeText(this, getString(R.string.share_partly, taken, uris.size), Toast.LENGTH_LONG).show()
                if (taken > 0 || note != null) startActivity(Intent(this, MainActivity::class.java).setAction(Inbox.SHARED).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                finish()
            }
        }
    }
}
