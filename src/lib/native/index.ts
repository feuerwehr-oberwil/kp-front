// Register native-only lifecycle triggers once per WebView.
import { App } from '@capacitor/app'
import { sync } from './planSync'
import { visibleInterval } from '../visibleInterval'

void sync()
void App.addListener('resume', () => void sync())
visibleInterval(() => void sync(), 6 * 60 * 60 * 1000, { leading: false })
