// Small helpers for streams, files and threads the plugins share.
package ch.kpfront.app

import android.content.Context
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** For answers of a server. Capacitor runs all plugins on one thread, and an alarm must not wait there. */
val background: ExecutorService = Executors.newCachedThreadPool()

/** Copies at most [limit] bytes; a longer stream fails, so nothing foreign fills the device. */
fun InputStream.copyUpTo(limit: Long, out: OutputStream): Long {
    val part = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
        val count = read(part)
        if (count < 0) return total
        total += count
        if (total > limit) throw IOException("More than $limit bytes")
        out.write(part, 0, count)
    }
}

fun InputStream.readUpTo(limit: Long): ByteArray = ByteArrayOutputStream().also { copyUpTo(limit, it) }.toByteArray()

/** A name from outside as a plain file name: no path, no hidden file, at most 120 characters. */
fun safeFileName(name: String?, otherwise: String): String {
    val plain = name.orEmpty().substringAfterLast('/').substringAfterLast('\\').filter { it >= ' ' && it !in "\"*:<>?|" }.trim().trimStart('.')
    if (plain.isEmpty()) return otherwise
    val ending = plain.substringAfterLast('.', "").takeIf { it.isNotEmpty() && it.length <= 8 }?.let { ".$it" }.orEmpty()
    return plain.removeSuffix(ending).take(120 - ending.length) + ending
}

fun Context.mainExecutorCompat() = ContextCompat.getMainExecutor(this)
