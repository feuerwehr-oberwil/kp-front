// What a new station still needs, for the Status page. The PREDICATES are the server's (backend
// api/system · `_setup`, the `setup` block of GET /api/system); this file gives a step its words, the
// page that finishes it, and whether a first Einsatz needs it. Every step names what leaving it
// undone COSTS: nothing here blocks anything.

import type { DeploymentConfig } from '../lib/deploymentConfig'
import { appConfig } from './adminAppConfig'

/** Row ids are a contract with `SETUP_ROWS` on the server. */
export interface SetupState {
  rows: { id: string; done: boolean }[]
  acknowledged: string[]
  complete: boolean
}

export interface SetupStep {
  id: string
  title: string
  detail: string
  /** where it is finished: a page id, or a job of Verbindungen as `verbindungen#<job>` */
  go: string
  first: boolean
}

/** The open steps, the server's order; one somebody ticked by hand is not open. Ticks are read off
 *  the draft, which has just been written to, and an id this build has no words for is skipped. */
export function openSetupSteps(setup: SetupState | null, cfg: DeploymentConfig | null): SetupStep[] {
  if (!setup || !cfg) return []
  const C = appConfig.copy.admin.setup
  const known: Record<string, Omit<SetupStep, 'id'>> = {
    name: { title: C.name, detail: C.nameOpen, go: 'identitaet', first: true },
    map: { title: C.map, detail: C.mapOpen, go: 'identitaet', first: true },
    users: { title: C.users, detail: C.usersOpen, go: 'mitglieder', first: true },
    personnel: { title: C.personnel, detail: C.personnelOpen, go: 'mannschaft', first: true },
    logo: { title: C.logo, detail: C.logoOpen, go: 'identitaet', first: false },
    fleet: { title: C.fleet, detail: C.fleetOpen, go: 'fahrzeuge', first: false },
    geocoder: { title: C.geocoder, detail: C.geocoderOpen, go: 'identitaet', first: false },
    sharepoint: { title: C.sharepoint, detail: C.sharepointOpen, go: 'verbindungen#plaene', first: false },
    monitoring: { title: C.monitoring, detail: C.monitoringOpen, go: 'verbindungen#outage', first: false },
  }
  const ticked = new Set(cfg.setup?.acknowledged ?? [])
  return setup.rows.flatMap(({ id, done }) => {
    const step = done || ticked.has(id) ? undefined : known[id]
    return step ? [{ id, ...step }] : []
  })
}
