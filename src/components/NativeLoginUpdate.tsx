// The native login gate has no workspace message strip. Load one only in the WebView.
import { Meldeleiste } from './Meldeleiste'
import { UpdateBanner } from './UpdateBanner'

export default function NativeLoginUpdate() {
  return <><UpdateBanner /><Meldeleiste /></>
}
