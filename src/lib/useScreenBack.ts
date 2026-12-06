import { useLayoutEffect } from 'react'

/** Give Android Back the screen's visible return action after any overlay has closed.
 *  `foreground`: take precedence over screens kept mounted beneath a full-screen surface.
 *  `root`: the last step before Android leaves the app (an Einsatz tab back to its Karte) –
 *  it runs only when no layer, screen or history entry took the press (lib/native/backButton). */
export function useScreenBack(onBack?: () => void, { root = false, foreground = false } = {}): void {
  useLayoutEffect(() => {
    if (!onBack) return
    const name = root ? 'kp-native-back-root' : 'kp-native-back'
    const back = (event: Event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      onBack()
    }
    window.addEventListener(name, back, foreground)
    return () => window.removeEventListener(name, back, foreground)
  }, [onBack, root, foreground])
}
