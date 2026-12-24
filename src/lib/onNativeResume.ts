/** Subscribe inside a native-only path. Cleanup can run before the bridge returns its handle. */
export function onNativeResume(callback: () => void) {
  let active = true
  const listener = import('@capacitor/app').then(({ App }) =>
    App.addListener('resume', () => { if (active) callback() }),
  ).catch(() => undefined)
  return () => {
    active = false
    void listener.then(handle => handle?.remove()).catch(() => {})
  }
}
