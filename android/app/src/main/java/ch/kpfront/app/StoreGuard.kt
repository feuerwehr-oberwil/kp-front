// Keeps the station's data on a phone that runs out of room.
//
// All the page stores (the Einsätze, what waits to be sent, plans, maps) is one «bucket» of the web
// view. With less than 2 GB free on the phone (10 % on a small one) the web view deletes whole
// buckets, also while the app is open, unless they are marked persistent. A page asks for that mark
// with navigator.storage.persist(); Chrome gives it to an installed web app, Android's web view
// always refuses (aw_permission_manager.cc, 111 to 159) and has no setting for it. So the app sets
// the mark itself, in the web view's own list of buckets.
//
// Call it before the process makes its first web view: later the web view holds the file. The list
// has no row for a station before its first page ran, so the mark comes with the next process.
package ch.kpfront.app

import android.content.Context
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READWRITE
import java.io.File

object StoreGuard {
    fun list(context: Context) = File(context.dataDir, "app_webview/Default/WebStorage/QuotaManager")

    /** Whether the bucket of [origin] is marked now. A list this code does not know stays as it is.
     *  With an SQLite of its own: the table is STRICT, and Android's (13 and older) cannot open that. */
    fun keep(list: File, origin: String): Boolean = list.isFile && runCatching {
        val db = BundledSQLiteDriver().open(list.path, SQLITE_OPEN_READWRITE)
        try {
            db.prepare("UPDATE buckets SET persistent = 1 WHERE name = '_default' AND storage_key = ? RETURNING id")
                .use { it.bindText(1, "$origin/"); it.step() }
        } finally { db.close() }
    }.getOrDefault(false)
}
