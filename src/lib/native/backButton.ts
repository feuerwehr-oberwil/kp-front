// Android delivers its system back gesture to Capacitor. Each press takes one way out, in this
// order: an open layer or screen (`kp-native-back`), browser history, the root step back to the
// Karte tab (`kp-native-back-root`, lib/useScreenBack · root), and only then Android puts the app
// away. It keeps running, as with the home gesture: a recording or the clock goes on.
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'

const handled = (name: string) => !window.dispatchEvent(new Event(name, { cancelable: true }))

if (Capacitor.getPlatform() === 'android') {
  void App.addListener('backButton', ({ canGoBack }) => {
    if (handled('kp-native-back')) return
    if (canGoBack) window.history.back()
    else if (!handled('kp-native-back-root')) void App.minimizeApp()
  })
}
