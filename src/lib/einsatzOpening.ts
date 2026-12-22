// One «Einsatz eröffnen», however many taps it takes.
//
// On a bad network the server opens the Einsatz and only its answer is lost: the wizard says
// «nicht erreichbar», the officer taps again, and there were two equal Einsätze. So the wizard
// gives the Einsatz its id BEFORE the first try and sends the same one with every retry; the
// server answers a known id with the Einsatz it already has (backend · create_incident). When that
// one was closed or deleted since, the retry opens a new one: read the id from the answer.
//
// ⚠️ Only while the form still says the same. A changed form may describe another Einsatz («Ölspur»,
// another point), and nothing is ever written onto the one that was found: somebody may have
// corrected it since. So any change makes a new id, and the retry opens as it always did.
import type { IncidentCreate } from './api/incidents'
import { newUuid } from './ids'

/** what one try sends: a create body whose time, when there is one, is a time */
type Body = Omit<IncidentCreate, 'id' | 'started_at'> & { started_at?: string }

/** The latest try. The wizard keeps it with its draft, so a reload retries the same Einsatz. */
export type Opening = { id: string; sent: Body }

const sameTime = (a: string | undefined, b: string | undefined) => a === b || Date.parse(String(a)) === Date.parse(String(b))

function sameBody(a: Body, b: Body): boolean {
  const { started_at: timeA, ...restA } = a
  const { started_at: timeB, ...restB } = b
  return sameTime(timeA, timeB)
    && (Object.keys({ ...restA, ...restB }) as (keyof typeof restA)[]).every((k) => (restA[k] ?? null) === (restB[k] ?? null))
}

/** The next try: the same one again while the form is unchanged, else a new one. */
export const nextTry = (before: Opening | undefined, body: Body): Opening =>
  before && sameBody(before.sent, body) ? before : { id: newUuid(), sent: body }

/** The pin each try sent, in memory only: a draft in the browser's storage holds no coordinates
 *  (lib/draftKeep). A sheet closed and opened again still knows it. A reload forgets it, in the form
 *  and here alike. */
const sentPins = new Map<string, Pick<Body, 'lat' | 'lng'>>()

/** The form of an opening a draft may keep in the browser's storage, and back. */
export function openingToDraft({ id, sent: { lat, lng, ...sent } }: Opening): Opening {
  sentPins.set(id, { lat, lng })
  return { id, sent }
}
export function openingFromDraft(kept: Opening | undefined): Opening | undefined {
  return kept && { id: kept.id, sent: { ...kept.sent, ...sentPins.get(kept.id) } }
}
