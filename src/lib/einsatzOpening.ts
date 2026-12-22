// One «Einsatz eröffnen», however many taps it takes.
//
// On a bad network the server opens the Einsatz and only its answer is lost: the wizard says
// «nicht erreichbar», the officer taps again, and there were two equal Einsätze. So the wizard
// gives the Einsatz its id BEFORE the first try and sends the same one with every retry; the
// server answers a known id with the Einsatz it already has (backend · create_incident).
//
// What the officer changes between two tries still counts: the Einsatz found that way was opened
// with the old text, so the wizard corrects it (`corrections`).
import type { IncidentCreate, IncidentFull } from './api/incidents'
import { newUuid } from './ids'

/** what one try sends: a create body whose time, when there is one, is a time */
type Body = Omit<IncidentCreate, 'id' | 'started_at'> & { started_at?: string }
type Field = keyof Body

/** The tries so far. The wizard keeps it with its draft, so a reload retries the same Einsatz. */
export type Opening = {
  id: string
  /** what the latest try sent */
  sent: Body
  /** the fields that differed between two tries of one open sheet – all a retry may correct */
  changed: Field[]
}

const sameValue = (field: Field, a: unknown, b: unknown) => field === 'started_at'
  ? a === b || Date.parse(String(a)) === Date.parse(String(b))
  : (a ?? null) === (b ?? null)

const differing = (a: Body, b: Body) =>
  (Object.keys({ ...a, ...b }) as Field[]).filter((f) => !sameValue(f, a[f], b[f]))

/** The next try. `sameSheet`: the form has stayed open since the last one. A form that was closed
 *  or reloaded and then changed in ANY way may describe another Einsatz («Ölspur», another point),
 *  so it gets an id of its own – the first one must never be rewritten into the second. */
export function nextTry(before: Opening | undefined, body: Body, sameSheet: boolean): Opening {
  const now = before ? differing(body, before.sent) : []
  if (!before || (now.length && !sameSheet)) return { id: newUuid(), sent: body, changed: [] }
  return { id: before.id, sent: body, changed: [...new Set([...before.changed, ...now])] }
}

/** The pin each try sent, in memory only: a draft in the browser's storage holds no coordinates
 *  (lib/draftKeep). A sheet closed and opened again still knows it; a reload forgets it. */
const sentPins = new Map<string, Pick<Body, 'lat' | 'lng'>>()

/** The form of an opening a draft may keep in the browser's storage, and back. */
export function openingToDraft({ id, sent: { lat, lng, ...sent }, changed }: Opening): Opening {
  sentPins.set(id, { lat, lng })
  return { id, sent, changed }
}
export function openingFromDraft(kept: Opening | undefined): Opening | undefined {
  return kept && { ...kept, sent: { ...kept.sent, ...sentPins.get(kept.id) } }
}

/** What to correct on an Einsatz an EARLIER try opened. A field that was the same in every try is
 *  left alone: somebody else may have corrected it since. */
export function corrections({ sent, changed }: Opening, found: IncidentFull): Partial<Body> {
  const { lat, lng, ...record } = found
  const late = changed.filter((f) => f in sent && f !== 'lat' && f !== 'lng'
    && !sameValue(f, sent[f], (record as Partial<Record<Field, unknown>>)[f]))
  const patch: Partial<Body> = Object.fromEntries(late.map((f) => [f, sent[f]]))
  // a cleared Alarmzeit is «now» on a create (the server stamps it): the moment it was opened
  if (changed.includes('started_at') && !sent.started_at) patch.started_at = found.created_at
  // One place, never half of it. An address without a pin of its own takes the old one's away.
  const moved = changed.includes('lat') || changed.includes('lng')
  if (sent.lat != null ? moved && (sent.lat !== lat || sent.lng !== lng) : late.includes('address')) {
    return { ...patch, lat: sent.lat ?? null, lng: sent.lng ?? null }
  }
  return patch
}
