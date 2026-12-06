import { useLayoutEffect } from 'react'

/** Give Android Back the screen's visible return action after any overlay has closed. */
export function useScreenBack(onBack?: () => void): void {
  useLayoutEffect(() => {
    if (!onBack) return
    const back = (event: Event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      onBack()
    }
    window.addEventListener('kp-native-back', back)
    return () => window.removeEventListener('kp-native-back', back)
  }, [onBack])
}
