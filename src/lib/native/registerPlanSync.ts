// Register native-only lifecycle triggers once per WebView.
import { App } from '@capacitor/app'
import { snapshot, sync } from './planSync'
import { visibleInterval } from '../visibleInterval'
import { onAccountKnown } from '../accountKnown'

void sync()
onAccountKnown(() => {
  // An anonymous launch request may still be in flight when sign-in finishes.
  if (snapshot().phase === 'running') void sync().then(() => { if (snapshot().phase === 'failed') void sync() })
  else void sync()
})
void App.addListener('resume', () => void sync())
visibleInterval(() => void sync(), 6 * 60 * 60 * 1000, { leading: false })
