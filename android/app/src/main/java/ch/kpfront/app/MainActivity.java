package ch.kpfront.app;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle state) {
        registerPlugin(PlanFolder.class);
        registerPlugin(AreaNetwork.class);
        super.onCreate(state);
    }
}
