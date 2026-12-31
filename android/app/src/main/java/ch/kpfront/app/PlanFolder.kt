// Publish verified cache files through the operator's persisted Storage Access Framework grant.
package ch.kpfront.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract as Docs
import androidx.activity.result.ActivityResult
import com.getcapacitor.*
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import org.json.JSONObject
import android.webkit.CookieManager
import java.net.URL
import java.net.HttpURLConnection
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Locale

@CapacitorPlugin(name = "PlanFolder")
class PlanFolder : Plugin() {
    private val resolver get() = context.contentResolver
    private val prefs get() = context.getSharedPreferences("plan-folder", 0)
    companion object {
        /** The station's folder is no longer this app's to read. Whether that is so now. */
        fun forget(context: Context): Boolean {
            val resolver = context.contentResolver
            resolver.persistedUriPermissions.toList().forEach {
                runCatching { resolver.releasePersistableUriPermission(it.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
            }
            return context.getSharedPreferences("plan-folder", 0).edit().clear().commit() && resolver.persistedUriPermissions.isEmpty()
        }
    }
    private fun grant(): Uri? = resolver.persistedUriPermissions.firstOrNull {
        it.isReadPermission && it.isWritePermission && it.uri.toString() == prefs.getString("tree", null)
    }?.uri

    @PluginMethod fun root(call: PluginCall) {
        call.resolve(JSObject().put("id", grant()?.toString() ?: JSONObject.NULL))
    }

    private fun picker() = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
        if (Build.VERSION.SDK_INT >= 26) putExtra(Docs.EXTRA_INITIAL_URI, grant())
    }
    @PluginMethod fun pick(call: PluginCall) = startActivityForResult(call, picker(), "picked")
    @ActivityCallback private fun picked(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) { call.resolve(); return }
        try {
            resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            check(prefs.edit().putString("tree", uri.toString()).commit())
            call.resolve()
        } catch (e: Exception) { call.reject("Folder permission failed", e) }
    }
    @PluginMethod fun show(call: PluginCall) = startActivityForResult(call, picker(), "shown")
    @ActivityCallback private fun shown(call: PluginCall?, result: ActivityResult) { call?.resolve() }

    private data class Entry(val uri: Uri, val name: String, val type: String)

    private fun entries(parent: Uri): List<Entry> {
        val children = Docs.buildChildDocumentsUriUsingTree(parent, Docs.getDocumentId(parent))
        val columns = arrayOf(Docs.Document.COLUMN_DOCUMENT_ID, Docs.Document.COLUMN_DISPLAY_NAME, Docs.Document.COLUMN_MIME_TYPE)
        return requireNotNull(resolver.query(children, columns, null, null, null)).use { rows ->
            buildList {
                while (rows.moveToNext()) add(Entry(Docs.buildDocumentUriUsingTree(parent, rows.getString(0)), rows.getString(1), rows.getString(2)))
            }
        }
    }

    private fun pathKey(path: String) = Normalizer.normalize(path, Normalizer.Form.NFC).lowercase(Locale.ROOT)

    private fun child(parent: Uri, name: String) = entries(parent).filter { pathKey(it.name) == pathKey(name) }.let {
        check(it.size <= 1)
        it.firstOrNull()?.uri
    }
    private fun checked(uri: Uri?, name: String): Uri {
        requireNotNull(uri)
        requireNotNull(resolver.query(uri, arrayOf(Docs.Document.COLUMN_DISPLAY_NAME), null, null, null)).use {
            check(it.moveToFirst() && it.getString(0) == name)
        }
        return uri
    }

    private fun rootUri(): Uri = requireNotNull(grant()).let { Docs.buildDocumentUriUsingTree(it, Docs.getTreeDocumentId(it)) }

    @PluginMethod fun inventory(call: PluginCall) {
        try {
            val paths = JSArray()
            fun scan(parent: Uri, prefix: String) {
                for (entry in entries(parent)) {
                    if (entry.type == Docs.Document.MIME_TYPE_DIR) scan(entry.uri, prefix + entry.name + "/")
                    else if (entry.name.endsWith(".pdf", true)) paths.put(prefix + entry.name)
                }
            }
            scan(rootUri(), "")
            call.resolve(JSObject().put("paths", paths).put("saf", true))
        } catch (e: Exception) { call.reject("Inventory failed", e) }
    }

    private fun target(call: PluginCall, create: Boolean): Pair<Uri?, String> {
        val root = rootUri()
        val path = requireNotNull(call.getString("path"))
        if (Regex("""_STAND \d{4}-\d{2}-\d{2} \d{4}\.txt""").matches(path)) return root to path
        val parts = path.split('/')
        require(parts.size == 2 && parts.all { it.isNotEmpty() && !it.startsWith('.') } && path.endsWith(".pdf", true))
        val parent = child(root, parts[0]) ?: if (create) checked(
            Docs.createDocument(resolver, root, Docs.Document.MIME_TYPE_DIR, parts[0]), parts[0]
        ) else null
        return parent to parts[1]
    }

    private fun length(uri: Uri): Long {
        val columns = arrayOf(Docs.Document.COLUMN_SIZE)
        requireNotNull(resolver.query(uri, columns, null, null, null)).use {
            check(it.moveToFirst() && !it.isNull(0))
            return it.getLong(0)
        }
    }
    @PluginMethod fun size(call: PluginCall) {
        try {
            val (parent, name) = target(call, false)
            val uri = parent?.let { child(it, name) }
            call.resolve(JSObject().put("bytes", uri?.let { length(it) } ?: -1L))
        } catch (e: Exception) { call.reject("Read failed", e) }
    }
    @PluginMethod fun remove(call: PluginCall) {
        try {
            val (parent, name) = target(call, false)
            if (call.getString("keepPath")?.let(::pathKey) == pathKey(requireNotNull(call.getString("path")))) { call.resolve(); return }
            parent?.let { child(it, name) }?.let { check(Docs.deleteDocument(resolver, it)) }
            call.resolve()
        } catch (e: Exception) { call.reject("Remove failed", e) }
    }

    private fun backupName(name: String) = name.dropLast(4) + " (alt).pdf"
    @PluginMethod fun restore(call: PluginCall) {
        try {
            val (dir, name) = target(call, false)
            val parent = requireNotNull(dir)
            check(child(parent, name) == null)
            checked(Docs.renameDocument(resolver, requireNotNull(child(parent, backupName(name))), name), name)
            call.resolve()
        } catch (e: Exception) { call.reject("Restore failed", e) }
    }

    private fun slot(call: PluginCall): File {
        val name = requireNotNull(call.getString("slot"))
        require(Regex("""kp-plan-[a-z0-9-]+\.tmp""").matches(name))
        return File(context.cacheDir, name)
    }

    private fun MessageDigest.hex() = digest().joinToString("") { "%02x".format(it) }
    // Snapshot a SAF document for bounded reads through the Filesystem bridge.
    @PluginMethod fun snapshot(call: PluginCall) {
        try {
            val (parent, name) = target(call, false)
            val uri = requireNotNull(child(requireNotNull(parent), name))
            requireNotNull(resolver.openInputStream(uri)).use { input ->
                slot(call).outputStream().use { output -> input.copyTo(output) }
            }
            call.resolve()
        } catch (e: Exception) { call.reject("Read failed", e) }
    }

    @PluginMethod fun digest(call: PluginCall) {
        try {
            val (parent, name) = target(call, false)
            val uri = requireNotNull(child(requireNotNull(parent), name))
            val digest = MessageDigest.getInstance("SHA-256")
            requireNotNull(resolver.openInputStream(uri)).use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    digest.update(buffer, 0, count)
                }
            }
            call.resolve(JSObject().put("hex", digest.hex()))
        } catch (e: Exception) { call.reject("Digest failed", e) }
    }

    @PluginMethod fun transfer(call: PluginCall) = background.execute {
        try {
            val resource = requireNotNull(call.getString("resource"))
            require(resource.startsWith("/api/reference/"))
            val url = URL(requireNotNull(StationAddress.chosen(context)) + resource)
            val connection = url.openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 30000
                connection.readTimeout = 60000
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                // the member's session is for the crew's part alone
                CookieManager.getInstance().getCookie(url.toString())?.split(';')?.filterNot { it.trim().startsWith("${CrewSync.COOKIE}=") }?.joinToString(";")?.let { connection.setRequestProperty("Cookie", it) }
                call.getString("linkMode")?.let { connection.setRequestProperty("X-Incident-Link", it) }
                check(connection.responseCode == 200)
                val version = connection.getHeaderField("X-Plan-Version") ?: ""
                val digest = MessageDigest.getInstance("SHA-256")
                connection.inputStream.use { input -> DigestOutputStream(slot(call).outputStream(), digest).use {
                    input.copyUpTo(call.data.getLong("size"), it)
                } }
                call.resolve(JSObject().put("version", version).put("digest", digest.hex()))
            } finally { connection.disconnect() }
        } catch (e: Exception) { call.reject("Download failed", e) }
    }

    @PluginMethod fun install(call: PluginCall) {
        try {
            val (dir, name) = target(call, true)
            val parent = requireNotNull(dir)
            val slot = slot(call)
            val tempName = "." + slot.name
            val staged = checked(Docs.createDocument(resolver, parent, "application/octet-stream", tempName), tempName)
            var published = false
            try {
                slot.inputStream().use { input -> requireNotNull(resolver.openOutputStream(staged)).use { input.copyTo(it) } }
                check(length(staged) == slot.length())
                val old = child(parent, name)
                if (old != null && name.endsWith(".pdf", true)) {
                    if (call.getBoolean("preserveExisting") == true) {
                        // A private copy is outside automatic backup cleanup.
                        val preferred = backupName(backupName(name))
                        val saved = if (preferred.toByteArray().size <= 255 && child(parent, preferred) == null) preferred
                            else slot.name.removeSuffix(".tmp") + " (alt) (alt).pdf"
                        checked(Docs.renameDocument(resolver, old, saved), saved)
                    } else {
                        val alt = backupName(name)
                        if (child(parent, alt) == null) checked(Docs.renameDocument(resolver, old, alt), alt)
                        else check(Docs.deleteDocument(resolver, old))
                    }
                } else old?.let { check(Docs.deleteDocument(resolver, it)) }
                checked(Docs.renameDocument(resolver, staged, name), name)
                published = true
            } finally { if (!published) runCatching { Docs.deleteDocument(resolver, staged) } }
            call.resolve()
        } catch (e: Exception) { call.reject("Install failed", e) }
    }
}
