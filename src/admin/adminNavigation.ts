// Stable admin destinations (/admin/<area>/<page>) and the ids old devices remember. Five areas –
// the chapters of station.yaml (backend station_file · CHAPTERS) – and «Alle Einstellungen». An area
// with several pages shows them as tabs. Bare /admin may resume a device preference; an explicit
// unknown path must not.
export type SectionId =
  | 'status' | 'einsaetze' | 'sicherung' | 'system'
  | 'mannschaft' | 'telefone' | 'mitglieder'
  | 'verbindungen'
  | 'objektplaene' | 'ebenen' | 'checklisten' | 'tafel' | 'material' | 'fahrzeugfotos' | 'arbeitsmappe' | 'objektbesuche'
  | 'identitaet' | 'fahrzeuge' | 'alarme' | 'doktrin'
  | 'einstellungen'

type GroupKey = 'groupStatus' | 'groupPeople' | 'groupConnections' | 'groupObjects' | 'groupStation' | 'groupAll'
interface NavGroup {
  id: string
  heading: GroupKey
  icon: string
  entries: readonly SectionId[]
}

export const ADMIN_NAV: readonly NavGroup[] = [
  { id: 'status', heading: 'groupStatus', icon: 'gauge', entries: ['status', 'einsaetze', 'sicherung', 'system'] },
  { id: 'leute', heading: 'groupPeople', icon: 'people', entries: ['mannschaft', 'telefone', 'mitglieder'] },
  { id: 'verbindungen', heading: 'groupConnections', icon: 'link', entries: ['verbindungen'] },
  {
    id: 'objekte', heading: 'groupObjects', icon: 'layers',
    entries: ['objektplaene', 'ebenen', 'checklisten', 'tafel', 'material', 'fahrzeugfotos', 'arbeitsmappe', 'objektbesuche'],
  },
  { id: 'station', heading: 'groupStation', icon: 'flag', entries: ['identitaet', 'fahrzeuge', 'alarme', 'doktrin'] },
  { id: 'einstellungen', heading: 'groupAll', icon: 'doc', entries: ['einstellungen'] },
]

/** Every page, flat, in the order of the areas. */
export const ADMIN_ENTRIES = ADMIN_NAV.flatMap((g) => g.entries)

/** The area a page sits in – every SectionId is in exactly one (see the test). */
export function adminAreaOf(id: SectionId): NavGroup {
  const group = ADMIN_NAV.find((g) => g.entries.includes(id))
  if (!group) throw new Error(`Unknown admin section: ${id}`)
  return group
}

// Page ids a device may still remember from before a page was merged or moved.
const ALIASES = new Map<string, SectionId>([
  ['karte', 'identitaet'], ['journal', 'einstellungen'], ['rapport', 'einstellungen'], ['uebersicht', 'status'],
  ['statistik', 'verbindungen'], ['erfassung', 'verbindungen'], ['einsatzlink', 'verbindungen'],
  ['zugaenge', 'verbindungen'], ['divera', 'verbindungen'], ['traccar', 'verbindungen'], ['links', 'verbindungen'],
])

/** A remembered page id (device preference), old ids included. */
export function resolveAdminSection(id: string | undefined): SectionId | null {
  if (!id) return null
  return ADMIN_ENTRIES.find((e) => e === id) ?? ALIASES.get(id) ?? null
}

export function adminSectionHref(id: SectionId): string {
  return `/admin/${adminAreaOf(id).id}/${id}`
}

/** null means no page was requested (bare /admin). One segment is a page id, an area (its first
 *  page) or an old id; two are area and page, where the page alone decides – an old address keeps
 *  working after its page moved. Anything that is not a page opens Status. */
export function adminSectionFromPath(path: string): SectionId | null {
  const clean = path.replace(/\/+$/, '')
  if (clean === '/admin') return null
  if (!clean.startsWith('/admin/')) return 'status'
  const parts = clean.slice('/admin/'.length).split('/')
  if (parts.length > 2) return 'status'
  return resolveAdminSection(parts[parts.length - 1])
    ?? (parts.length === 1 ? ADMIN_NAV.find((g) => g.id === parts[0])?.entries[0] : undefined)
    ?? 'status'
}
