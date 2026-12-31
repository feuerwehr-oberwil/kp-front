// The Einsatz and plan pickers prefer their live list. If the station is unreachable,
// the home map's catalogue supplies the same selections, including versioned PDF IDs.
import { useEffect, useState } from 'react'
import { listObjects, type ObjectWithPlans } from '../incidents'
import { storedStationObjects, type StationObjects } from '../api/stationReference'
import { ApiError, isUnverifiable } from '../api'
import { onLinkPage } from '../linkMode'
import { hasCachedUser } from '../userCache'
import { useAttempt } from '../useAttempt'
import { useOnline } from '../useOnline'
import { haversineM } from '../geo'
import type { LngLat } from '../../types'
import { searchObjects } from './search'
import { matchesAnyQuery, searchQuery } from '../search'
import { sortObjects } from './places'

type Catalogue = { source: 'network'; objects: ObjectWithPlans[] } | { source: 'device'; catalogue: StationObjects }

/** Load once per open picker and refresh when the connection or reference position changes. */
export function usePickerObjects(open: boolean, center?: LngLat | null) {
  const online = useOnline()
  const near = center?.join(',')
  const [data, setData] = useState<Catalogue | null>(null)
  const [error, setError] = useState(false)
  const { attempt, again } = useAttempt(error)
  useEffect(() => {
    if (!open) return
    let active = true
    async function load(): Promise<Catalogue> {
      if (online) {
        try { return { source: 'network', objects: await listObjects(undefined, near) } }
        catch (e) { if (!isUnverifiable(e) && !(e instanceof ApiError && e.status >= 500)) throw e }
      }
      const catalogue = onLinkPage() || !(await hasCachedUser()) ? null : await storedStationObjects()
      if (!catalogue) throw new Error('No device catalogue')
      return { source: 'device', catalogue }
    }
    setData(null)
    setError(false)
    void load().then((value) => { if (active) setData(value) })
      .catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [open, near, online, attempt])
  return { data, error, again }
}

/** Convert device hits to the picker contract only after matching aliases and ranking the rows. */
export function pickerObjects(data: Catalogue | null, query: string, center?: LngLat | null, plansOnly = false): ObjectWithPlans[] {
  if (!data) return []
  const needle = searchQuery(query)
  if (data.source === 'network') {
    return sortObjects(needle ? data.objects.filter((o) => matchesAnyQuery(needle, o.name, o.address)) : data.objects, needle)
  }
  const catalogue = data.catalogue
  const objects = plansOnly ? catalogue.objects.filter(o => o.plans.length) : catalogue.objects
  const hits = needle ? searchObjects(objects, query, center, objects.length) : objects.map(obj => ({
    obj, distanceM: center && obj.lng != null && obj.lat != null ? haversineM(center, [obj.lng, obj.lat]) : null,
  }))
  const rows = hits.map(({ obj, distanceM }) => ({
    id: obj.id, name: obj.name, address: obj.address, locality: obj.locality, lat: obj.lat, lng: obj.lng,
    measures: obj.measures, remarks: obj.remarks, measures_source: obj.measuresSource,
    distance_m: distanceM, source_note: null, filing_folder: null, updated_at: obj.updatedAt ?? catalogue.generatedAt,
    plans: obj.plans.map(p => ({
      id: p.id, object_id: obj.id, module: p.module, kind: 'pdf', title: p.title,
      current_version: p.version, updated_at: p.updatedAt ?? catalogue.generatedAt, content_type: 'application/pdf',
      source_type: 'device', source_note: null, size_bytes: null, feature_count: null, fetch_url: null,
    })),
  }))
  return needle ? rows : sortObjects(rows, null)
}
