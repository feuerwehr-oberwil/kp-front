// «Karte & Objekte» — the search (docs/karte-objekte.md · «The viewer»): the station's objects
// by name, alias and address (lib/karte/search), and addresses from the geocoder. A text that
// reads as coordinates (lib/coordParse) is neither: it is one point, found on the device.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { parseCoordinate } from '../../lib/coordParse'
import { focusWithoutPan } from '../../lib/iosKeyboard'
import { geocodeSearch, type GeoHit } from '../../lib/incidents'
import type { StationObject } from '../../lib/api/stationReference'
import { nearestObjects, searchObjects } from '../../lib/karte/search'
import type { LngLat } from '../../types'
import type { AddrState } from './KarteSearch'

/** The map's query and whether its list is open, and the Checkliste's own query (the same field
 *  in the bar, its own words — the map's stay for the way back). On a phone the field lives in a
 *  slide-up (review round 3, owner: «Einsätze ▾ + a search button», the sheet «like Ebenen», the
 *  keyboard right away): `sheetFieldRef` is its field, focused the moment the sheet opens.
 *  Addresses are asked from three letters, a beat after the typing stops, and only online –
 *  never for typed coordinates (`coord`), which are no address.
 *  ⚠️ On a phone the query lives as long as its sheet (UX pattern sweep 29.11.2026, owner: the field
 *  has no ✕ of its own – `noClear` – and a pick wrote «Schloss Musterdorf» into it for the next
 *  search to backspace away): every way out – ✕, Esc, a push down, a pick – empties it,
 *  as the Trupp finder's does. The tablet's bar keeps it: the name of the pick stays in sight there. */
export function useKarteSearch(objects: readonly StationObject[], center: LngLat, online: boolean, phone: boolean) {
  const [query, setQuery] = useState('')
  const [searchOpen, setOpen] = useState(false)
  const setSearchOpen = useCallback((open: boolean) => { setOpen(open); if (!open && phone) setQuery('') }, [phone])
  const [libQuery, setLibQuery] = useState('')
  const sheetFieldRef = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (phone && searchOpen) focusWithoutPan(sheetFieldRef.current)
  }, [phone, searchOpen])
  const [addr, setAddr] = useState<{ q: string; state: 'ok' | 'error'; list: GeoHit[] }>({ q: '', state: 'ok', list: [] })
  const q = query.trim()
  const coord = useMemo(() => parseCoordinate(q), [q])
  useEffect(() => {
    if (coord || !online || q.length < 3) return
    let alive = true
    const t = setTimeout(() => {
      geocodeSearch(q, 6).then((list) => { if (alive) setAddr({ q, state: 'ok', list }) })
        .catch(() => { if (alive) setAddr({ q, state: 'error', list: [] }) })
    }, 250)
    return () => { alive = false; clearTimeout(t) }
  }, [q, online, coord])
  const addrState: AddrState = !q ? 'idle' : !online ? 'offline' : q.length < 3 ? 'short' : addr.q !== q ? 'loading' : addr.state
  const hits = useMemo(() => searchObjects(objects, query, center), [objects, query, center])
  const nearest = useMemo(() => nearestObjects(objects, center), [objects, center])
  return {
    query, setQuery, searchOpen, setSearchOpen, libQuery, setLibQuery, sheetFieldRef,
    addrState, addresses: addrState === 'ok' ? addr.list : [], hits, nearest, coord,
  }
}
