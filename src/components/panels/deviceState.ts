import { createContext, useContext, useEffect } from 'react'

/** What this device holds offline, as one state: whole, a hint, or the operator is needed. */
export type OfflineState = 'ok' | 'warn' | 'red'

/** What the offline list of «Dieses Gerät» reports up to the page and to the row in Einstellungen – the
 *  probing list (OfflineReadiness in an Einsatz, KarteDeviceRows on home) is the caller's, so the state
 *  travels by context rather than through every caller. Outside them: a no-op. */
export const OfflineStateContext = createContext<(s: OfflineState) => void>(() => {})

/** Report the state once it is known (null while still probing). */
export function useReportOfflineState(state: OfflineState | null): void {
  const report = useContext(OfflineStateContext)
  useEffect(() => { if (state) report(state) }, [state, report])
}
