// Register tablet-only features once per WebView.
import { startNativePush } from './push'
void startNativePush()?.catch(() => {})
import './downloadLinks'
import './registerPlanSync'
import './backButton'
import './swipeBack'
