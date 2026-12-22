// The phone's camera with place, its document scanner and dictation (src/lib/native/features.ts ·
// Capture). Every permission is asked when somebody uses the part. Results are files in the app's
// cache; the page takes them over at once and they go a day later.
//
// · Dictation runs on the phone only (Android 12 and later with Google's German speech pack): no
//   sound leaves it. Without that there is none, rather than one that sends the voice away.
// · The scanner is a part of the Google Play services with its own screen; the app sees the result.
package ch.kpfront.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import androidx.core.location.LocationManagerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import java.io.File

/** Only there where the phone can do it: the page draws no button without them (features · canDictate, canScan). */
@CapacitorPlugin(name = "Dictates")
class Dictates : Plugin() {
    companion object { fun on(context: Context) = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }
}
@CapacitorPlugin(name = "Scans")
class Scans : Plugin() {
    companion object {
        fun on(context: Context) = GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
    }
}

@CapacitorPlugin(name = "Capture", permissions = [
    Permission(alias = "camera", strings = [Manifest.permission.CAMERA]),
    Permission(alias = "place", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
    Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO]),
])
class Capture : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var scanner: ActivityResultLauncher<IntentSenderRequest>
    private var scanCall: PluginCall? = null
    private var dictation: Dictation? = null
    private var photo: File? = null

    override fun load() {
        scanner = bridge.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult(), ::scanned)
    }

    private fun folder() = File(context.cacheDir, "capture").apply {
        mkdirs()
        listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 24 * 3600_000L }?.forEach { it.delete() }
    }
    private fun phoneFile(file: File, name: String, mime: String) = JSObject().put("path", file.absolutePath).put("name", name).put("mime", mime)

    // Photo

    @PluginMethod fun photo(call: PluginCall) {
        if (getPermissionState("camera") == PermissionState.GRANTED && getPermissionState("place") in listOf(PermissionState.GRANTED, PermissionState.DENIED)) shoot(call)
        else requestPermissionForAliases(arrayOf("camera", "place"), call, "mayShoot")
    }
    /** A photo without its place is still a photo; without the camera there is none. */
    @PermissionCallback private fun mayShoot(call: PluginCall) {
        if (getPermissionState("camera") == PermissionState.GRANTED) shoot(call) else call.reject("Camera not allowed", "denied")
    }
    private fun shoot(call: PluginCall) {
        val file = File(folder(), "foto-${System.currentTimeMillis()}.jpg").also { photo = it }
        val target = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, target)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (camera.resolveActivity(context.packageManager) == null) return call.reject("No camera app", "failed")
        startActivityForResult(call, camera, "shot")
    }
    @ActivityCallback private fun shot(call: PluginCall?, result: ActivityResult) {
        val file = photo ?: return
        photo = null
        if (call == null) return
        if (result.resultCode != Activity.RESULT_OK || file.length() == 0L) {
            file.delete()
            return call.reject("Cancelled", "cancelled")
        }
        val at = System.currentTimeMillis()
        place { where ->
            val answer = phoneFile(file, file.name, "image/jpeg").put("at", at)
            where?.let { answer.put("lat", it.latitude).put("lon", it.longitude).put("accuracy", it.accuracy.toDouble()) }
            call.resolve(answer)
        }
    }

    /** Where the phone is now: a fix of the last half minute, or a new one within six seconds. */
    @SuppressLint("MissingPermission") private fun place(then: (Location?) -> Unit) {
        val places = context.getSystemService(LocationManager::class.java)
        if (getPermissionState("place") != PermissionState.GRANTED && !coarseOnly()) return then(null)
        fun fresh(location: Location?) = location?.takeIf { System.currentTimeMillis() - it.time < 30_000 }
        val providers = places.getProviders(true)
        providers.firstNotNullOfOrNull { fresh(runCatching { places.getLastKnownLocation(it) }.getOrNull()) }?.let { return then(it) }
        val provider = listOf("fused", LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).firstOrNull { it in providers } ?: return then(null)
        val stop = CancellationSignal()
        var answered = false
        fun answer(location: Location?) { if (!answered) { answered = true; stop.cancel(); then(location) } }
        main.postDelayed({ answer(null) }, 6000)
        runCatching { LocationManagerCompat.getCurrentLocation(places, provider, stop, context.mainExecutorCompat()) { answer(it) } }
            .onFailure { answer(null) }
    }
    /** «Ungefähr» in Android's dialog grants half of the pair. */
    private fun coarseOnly() = context.checkCallingOrSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED

    // Scan

    @PluginMethod fun scan(call: PluginCall) {
        if (scanCall != null) return call.reject("A scan is open", "failed")
        val options = GmsDocumentScannerOptions.Builder().setGalleryImportAllowed(false).setPageLimit(30)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL).setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF).build()
        scanCall = call
        GmsDocumentScanning.getClient(options).getStartScanIntent(activity)
            .addOnSuccessListener { scanner.launch(IntentSenderRequest.Builder(it).build()) }
            // no Play services, too little memory, or the scanner was never loaded and there is no network
            .addOnFailureListener { scanCall = null; call.reject("No document scanner", "old", it as? Exception) }
    }
    private fun scanned(result: ActivityResult) {
        val call = scanCall ?: return
        scanCall = null
        val pdf = if (result.resultCode == Activity.RESULT_OK) GmsDocumentScanningResult.fromActivityResultIntent(result.data)?.pdf else null
        if (pdf == null) return call.reject("Cancelled", "cancelled")
        try {
            val name = safeFileName(call.getString("name"), "Scan").removeSuffix(".pdf") + ".pdf"
            val file = File(folder(), "scan-${System.currentTimeMillis()}.pdf")
            requireNotNull(context.contentResolver.openInputStream(pdf.uri)).use { from -> file.outputStream().use { from.copyUpTo(200_000_000, it) } }
            call.resolve(phoneFile(file, name, "application/pdf").put("pages", pdf.pageCount))
        } catch (e: Exception) { call.reject("Scan lost", "failed", e) }
    }

    // Dictation

    @PluginMethod fun dictate(call: PluginCall) {
        if (call.getString("action") != "start") {
            main.post { dictation?.stop(); call.resolve() }
            return
        }
        if (!Dictates.on(context)) return call.reject("No speech recognition on this phone", "old")
        if (getPermissionState("microphone") != PermissionState.GRANTED) requestPermissionForAlias("microphone", call, "mayListen") else listen(call)
    }
    @PermissionCallback private fun mayListen(call: PluginCall) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) listen(call) else call.reject("Microphone not allowed", "denied")
    }
    private fun listen(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 31) return call.reject("Old", "old")
        val words = call.getArray("words")?.toList<Any>()?.map { it.toString() }.orEmpty()
        main.post {
            dictation?.drop()
            dictation = Dictation(words).also { it.listen() }
            call.resolve()
        }
    }
    override fun handleOnPause() { dictation?.stop() }
    override fun handleOnDestroy() { dictation?.drop() }

    /** Android ends a recognition at every pause; this one goes on until `stop`. On the main thread. */
    @RequiresApi(31) private inner class Dictation(words: List<String>) : RecognitionListener {
        private val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context).also { it.setRecognitionListener(this) }
        private val order = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "de-DE").putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .apply {
                if (Build.VERSION.SDK_INT >= 33) {
                    putExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(words.take(100)))
                    putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
                }
            }
        private var said = ""
        private var part = ""
        private var stopping = false
        private var over = false

        fun listen() = recognizer.startListening(order)
        fun stop() {
            if (stopping || over) return
            stopping = true
            recognizer.stopListening()
            main.postDelayed({ finish() }, 3000)
        }
        fun drop() { if (!over) { over = true; recognizer.destroy() } }

        private fun whole() = listOf(said, part).filter { it.isNotBlank() }.joinToString(" ")
        private fun tell(final: Boolean, problem: String? = null) =
            notifyListeners("heard", JSObject().put("text", whole()).put("final", final).apply { problem?.let { put("problem", it) } })
        private fun finish(problem: String? = null) {
            if (over) return
            drop()
            if (dictation === this) dictation = null
            tell(true, problem)
        }
        private fun next() { said = whole(); part = ""; if (stopping) finish() else { tell(false); listen() } }
        private fun best(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

        override fun onPartialResults(results: Bundle?) { best(results).takeIf { it.isNotBlank() && !over }?.let { part = it; tell(false) } }
        override fun onResults(results: Bundle?) { if (over) return; best(results).takeIf { it.isNotBlank() }?.let { part = it }; next() }
        override fun onError(error: Int) {
            if (over) return
            when (error) {
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> next()
                SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> {
                    // Android offers to load the German pack; it is there for the next try
                    if (Build.VERSION.SDK_INT >= 33) runCatching { recognizer.triggerModelDownload(order) }
                    finish(context.getString(R.string.dictation_language))
                }
                else -> if (stopping) finish() else finish(context.getString(R.string.dictation_failed))
            }
        }
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rms: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(type: Int, params: Bundle?) {}
    }
}
