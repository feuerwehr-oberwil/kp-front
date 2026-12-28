// Two small parts of the phone: the app's one short buzz and its page in the settings.
package ch.kpfront.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.HapticFeedbackConstants
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** lib/haptics. Follows the phone's own setting for touch vibration and needs no permission. */
@CapacitorPlugin(name = "Feel")
class Feel : Plugin() {
    @PluginMethod fun buzz(call: PluginCall) = activity.runOnUiThread {
        activity.window.decorView.performHapticFeedback(
            if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS)
        call.resolve()
    }
}

@CapacitorPlugin(name = "PhoneSettings")
class PhoneSettings : Plugin() {
    @PluginMethod fun open(call: PluginCall) {
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
        call.resolve()
    }
}
