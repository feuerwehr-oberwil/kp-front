import { lazy } from 'react'

/** The wall monitor in the Magazin (/monitor): its own small chunk, no login – the device cookie of
 *  the Stations-Terminal is its credential (backend api/monitor). */
export const MonitorApp = lazy(() => import('./MonitorApp'))
