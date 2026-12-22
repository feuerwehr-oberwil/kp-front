import { useEffect } from 'react'
import { getIncidentMeta } from './incidents'

// The text the Leitstelle sent with an Einsatz, as the Rapport reads it (ReportPreflight splits it
// with lib/alarmText). It is not part of the list's IncidentMeta, so it costs a read of its own –
// made when the Einsatz opens (workspace/useWarmUps), so the Rapport stands with the
// Alarmmeldung in place instead of pushing its form down a second later (22.12.2026).

/** The last text read per Einsatz id, for this page load. The Rapport shows it while a new read
 *  runs or fails (Astra hunt kp-front-6); the text is the server's and never edited here, so a
 *  stale copy is at worst the message before an Einsatzdaten correction. */
export const lastDispatchText = new Map<string, string>()

const running = new Map<string, Promise<string>>()

/** Read it from the server and remember it; a read already under way is shared. Rejects when the
 *  read fails – the caller says so. */
export function readDispatchText(id: string): Promise<string> {
  const read = running.get(id) ?? (async () => {
    // without the workspace blob: only `text` is read here
    const text = (await getIncidentMeta(id)).text ?? ''
    lastDispatchText.set(id, text)
    return text
  })().finally(() => running.delete(id))
  running.set(id, read)
  return read
}

/** Reads it ahead, as soon as the Einsatz opens; null = nobody here will ask for it. A failed read
 *  is the Rapport's to say, when it is opened and reads again. */
export function useDispatchTextAhead(id: string | null): void {
  useEffect(() => { if (id) readDispatchText(id).catch(() => {}) }, [id])
}
