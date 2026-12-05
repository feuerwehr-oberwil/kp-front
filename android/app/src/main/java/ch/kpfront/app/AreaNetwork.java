// The station map download may run only on a connected, unmetered network.
package ch.kpfront.app;

import android.content.Context;
import android.net.ConnectivityManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AreaNetwork")
public class AreaNetwork extends Plugin {
    @PluginMethod
    public void status(PluginCall call) {
        ConnectivityManager manager = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        JSObject result = new JSObject();
        result.put("unmetered", manager.getActiveNetwork() != null && !manager.isActiveNetworkMetered());
        call.resolve(result);
    }
}
