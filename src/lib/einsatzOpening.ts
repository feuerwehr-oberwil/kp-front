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
  /** the fields that differed between two tries – all a retry may correct */
  changed: Field[]
}

const sameValue = (field: Field, a: unknown, b: unknown) => field === 'started_at'
  ? Date.parse(String(a)) === Date.parse(String(b))
  : (a ?? null) === (b ?? null)

const differing = (body: Body, from: Partial<Record<Field, unknown>>) =>
  (Object.keys(body) as Field[]).filter((f) => !sameValue(f, body[f], from[f]))

/** The next try. `sameSheet`: the form has stayed open since the last one. A form that was closed
 *  or reloaded and then got another Stichwort or address may describe another Einsatz, so it gets
 *  an id of its own – the first one must never be rewritten into the second. */
export function nextTry(before: Opening | undefined, body: Body, sameSheet: boolean): Opening {
  const now = before ? differing(body, before.sent) : []
  const another = !sameSheet && (now.includes('title') || now.includes('address'))
  if (!before || another) return { id: newUuid(), sent: body, changed: [] }
  return { id: before.id, sent: body, changed: [...new Set([...before.changed, ...now])] }
}

/** The part a draft may keep in the browser's storage: no coordinates (lib/draftKeep). */
export function storedOpening({ id, sent: { lat: _lat, lng: _lng, ...sent }, changed }: Opening): Opening {
  return { id, sent, changed }
}

/** What to correct on an Einsatz an EARLIER try opened. A field that was the same in every try is
 *  left alone: somebody else may have corrected it since. */
export function corrections({ sent, changed }: Opening, found: IncidentFull): Partial<Body> {
  const late = differing(sent, found).filter((f) => changed.includes(f))
  const patch: Partial<Body> = Object.fromEntries(late.map((f) => [f, sent[f]]))
  // the pin belongs to the address: without a new one, the old address's pin must not stay
  if (late.includes('address') && sent.lat == null) return { ...patch, lat: null, lng: null }
  return patch
}
