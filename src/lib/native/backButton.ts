// Android delivers its system back gesture to Capacitor. Each press takes one way out.
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { closeTopBackLayer } from '../overlays/layer'
import { whenSettled } from '../../objectVisits/route'

if (Capacitor.getPlatform() === 'android') {
  void App.addListener('backButton', ({ canGoBack }) => {
    whenSettled(() => {
      if (closeTopBackLayer()) return
      if (!window.dispatchEvent(new Event('kp-native-back', { cancelable: true }))) return
      if (canGoBack) window.history.back()
      else void App.exitApp()
    })
  })
}
