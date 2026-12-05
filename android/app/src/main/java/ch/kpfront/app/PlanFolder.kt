// Publish verified cache files through the operator's persisted Storage Access Framework grant.
package ch.kpfront.app

import android.app.Activity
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

@CapacitorPlugin(name = "PlanFolder")
class PlanFolder : Plugin() {
    private val resolver get() = context.contentResolver
    private val prefs get() = context.getSharedPreferences("plan-folder", 0)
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

    private fun child(parent: Uri, name: String): Uri? {
        val children = Docs.buildChildDocumentsUriUsingTree(parent, Docs.getDocumentId(parent))
        val columns = arrayOf(Docs.Document.COLUMN_DOCUMENT_ID, Docs.Document.COLUMN_DISPLAY_NAME)
        requireNotNull(resolver.query(children, columns, null, null, null)).use { rows ->
            while (rows.moveToNext()) {
                if (rows.getString(1) == name) return Docs.buildDocumentUriUsingTree(parent, rows.getString(0))
            }
        }
        return null
    }

    private fun target(call: PluginCall, create: Boolean): Pair<Uri?, String> {
        val tree = requireNotNull(grant())
        val root = Docs.buildDocumentUriUsingTree(tree, Docs.getTreeDocumentId(tree))
        val path = requireNotNull(call.getString("path"))
        if (Regex("""_STAND \d{4}-\d{2}-\d{2} \d{4}\.txt""").matches(path)) return root to path
        val parts = path.split('/')
        require(parts.size == 2 && parts.all { it.isNotEmpty() && !it.startsWith('.') } && path.endsWith(".pdf", true))
        val parent = child(root, parts[0]) ?: if (create) requireNotNull(
            Docs.createDocument(resolver, root, Docs.Document.MIME_TYPE_DIR, parts[0])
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
            parent?.let { child(it, name) }?.let { check(Docs.deleteDocument(resolver, it)) }
            call.resolve()
        } catch (e: Exception) { call.reject("Remove failed", e) }
    }

    // Recover a replacement interrupted between the two provider renames before trying again.
    @PluginMethod fun install(call: PluginCall) {
        try {
            val (dir, name) = target(call, true)
            val parent = requireNotNull(dir)
            val backupName = ".kp-old-" + name
            child(parent, backupName)?.let {
                if (child(parent, name) == null) requireNotNull(Docs.renameDocument(resolver, it, name))
                else check(Docs.deleteDocument(resolver, it))
            }
            val tempName = ".kp-plan-copy.tmp"
            child(parent, tempName)?.let { check(Docs.deleteDocument(resolver, it)) }
            val staged = requireNotNull(Docs.createDocument(resolver, parent, "application/octet-stream", tempName))
            val slot = File(context.cacheDir, "kp-plan-copy.tmp")
            var published = false
            try {
                slot.inputStream().use { input -> requireNotNull(resolver.openOutputStream(staged)).use { input.copyTo(it) } }
                check(length(staged) == slot.length())
                val backup = child(parent, name)?.let { requireNotNull(Docs.renameDocument(resolver, it, backupName)) }
                try {
                    requireNotNull(Docs.renameDocument(resolver, staged, name))
                    check(child(parent, name) != null)
                    published = true
                } catch (e: Exception) {
                    backup?.let { Docs.renameDocument(resolver, it, name) }
                    throw e
                }
                backup?.let { check(Docs.deleteDocument(resolver, it)) }
            } catch (e: Exception) {
                if (!published) runCatching { Docs.deleteDocument(resolver, staged) }
                throw e
            }
            call.resolve()
        } catch (e: Exception) { call.reject("Install failed", e) }
    }
}
