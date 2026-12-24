// Android bridge for map network cost and free space, notification settings and push token removal.
package ch.kpfront.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import android.net.ConnectivityManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import kotlin.Unit;

@CapacitorPlugin(name = "AreaNetwork")
public class AreaNetwork extends Plugin {
    @PluginMethod
    public void notificationStatus(PluginCall call) {
        JSObject result = new JSObject();
        result.put("enabled", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        result.put("hasChannels", Build.VERSION.SDK_INT >= Build.VERSION_CODES.O);
        call.resolve(result);
    }

    @PluginMethod
    public void deletePushToken(PluginCall call) {
        if (getBridge().getPlugin("PushNotifications") == null) {
            call.unavailable();
            return;
        }
        PushToken.INSTANCE.forget(getContext(), done -> {
            if (done) call.resolve();
            else call.reject("FCM token deletion failed");
            return Unit.INSTANCE;
        });
    }

    /** Before a new registration: whether the last one is really gone (PushToken.kt). */
    @PluginMethod
    public void settlePushToken(PluginCall call) {
        PushToken.INSTANCE.settle(getContext(), done -> {
            call.resolve(new JSObject().put("settled", done));
            return Unit.INSTANCE;
        });
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        String app = getContext().getPackageName();
        Intent settings = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app)
            : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + app));
        getActivity().startActivity(settings);
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        ConnectivityManager manager = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        JSObject result = new JSObject();
        result.put("unmetered", manager.getActiveNetwork() != null && !manager.isActiveNetworkMetered());
        // the phone's real room: the web view says «used + 10 GB», whatever is free
        result.put("free", getContext().getFilesDir().getUsableSpace());
        call.resolve(result);
    }
}
