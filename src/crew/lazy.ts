// The crew module's parts as the app mounts them (docs/crew.md). The start file holds only these doors
// and opens them only for a station with `crew.enabled` – ./start · opensCrew.
import { lazy } from 'react'

const parts = () => import('./parts')

export const AlarmBar = lazy(() => parts().then((p) => p.alarmBar()))
export const RingSheet = lazy(() => parts().then((p) => p.ringSheet()))
export const CrewCount = lazy(() => parts().then((p) => p.crewCount()))
export const CrewApp = lazy(() => parts().then((p) => p.crewApp()))
